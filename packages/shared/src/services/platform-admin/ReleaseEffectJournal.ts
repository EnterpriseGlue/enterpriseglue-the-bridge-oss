import { createHash, randomUUID } from 'node:crypto';
import { In, type DataSource, type EntityManager } from 'typeorm';
import { ReleaseEffectEntry } from '../../infrastructure/persistence/entities/PluginPlatform.js';
import { getDataSource } from '../../db/data-source.js';
import {
  assertReleaseCohortOpen, configuredReleaseEffectRuntimeBinding,
  type ReleaseEffectRuntimeBindingV1,
} from './ReleaseEffectSettlementService.js';

export const journalSources = [
  'release_runtime_membership', 'plugin_gateway_invocation', 'plugin_manager_lifecycle',
  'engine_api_mutation', 'engine_backstop_sync', 'config_runtime_reconciliation',
  'git_remote_mutation', 'email_delivery', 'tenant_secret_broker_mutation', 'diagnostic_bundle_handoff',
] as const;
export type JournalSource = typeof journalSources[number];

const hash = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const digest = /^[a-f0-9]{64}$/;
export interface EffectIdentity {
  releaseId: string;
  cohortEpoch: number;
  sourceId: JournalSource;
  operationHash: string;
}
// The primary key of an intent must survive a release change. Two open
// cohorts can overlap during an upgrade. Their row locks are independent,
// so the database, not a preliminary existence check, enforces uniqueness.
// A terminal receipt always belongs to the release that admitted the work.
const rowId = (id: EffectIdentity, event: 'intent' | 'terminal') => event === 'intent'
  ? hash(id.sourceId, id.operationHash, event)
  : hash(id.releaseId, id.cohortEpoch, id.sourceId, id.operationHash, event);

function identity(binding: ReleaseEffectRuntimeBindingV1, sourceId: JournalSource, key: string): EffectIdentity | null {
  const { releaseId, cohortEpoch } = binding;
  if (cohortEpoch === undefined && !binding.managedPooledCloud) return null;
  if (!releaseId || !cohortEpoch || !Number.isSafeInteger(cohortEpoch) || cohortEpoch < 1 ||
      !journalSources.includes(sourceId) || !key || key.length > 1024) throw Error('Invalid release operation');
  return { releaseId, cohortEpoch, sourceId, operationHash: hash(sourceId, key) };
}

// Queue claims share their transaction with admission. For inline calls
// begin() commits an independent transaction BEFORE crossing the network.
export async function insertIntent(
  manager: EntityManager, sourceId: JournalSource, key: string,
  runtime = configuredReleaseEffectRuntimeBinding(),
): Promise<EffectIdentity | null> {
  const id = identity(runtime, sourceId, key);
  if (!id) return null;
  if (!manager.queryRunner?.isTransactionActive) throw Error('Release admission requires a transaction');
  await assertReleaseCohortOpen(manager, id.releaseId, runtime);
  const repo = manager.getRepository(ReleaseEffectEntry);
  const entry = rowId(id, 'intent');
  // The unique intent key is also the fence against a lost response. Never
  // invoke the provider on a duplicate, even if a terminal row exists.
  if (await repo.existsBy({ id: entry })) throw Error('Release operation already admitted');
  await repo.insert({ ...id, id: entry, phase: 'intent', receiptHash: null, recordedAt: Date.now() });
  return id;
}

async function appendResult(
  manager: EntityManager, id: EffectIdentity, phase: 'confirmed' | 'rejected', evidence: string,
): Promise<void> {
  if (!evidence || evidence.length > 4096 || !['confirmed', 'rejected'].includes(phase)) {
    throw Error('Missing terminal evidence');
  }
  const repo = manager.getRepository(ReleaseEffectEntry);
  const intent = await repo.findOneBy({ id: rowId(id, 'intent') });
  if (!intent || intent.phase !== 'intent' || intent.sourceId !== id.sourceId ||
      intent.releaseId !== id.releaseId || Number(intent.cohortEpoch) !== id.cohortEpoch ||
      intent.operationHash !== id.operationHash || intent.receiptHash !== null) throw Error('Release intent mismatch');
  const terminal = rowId(id, 'terminal');
  const receiptHash = hash(terminal, phase, evidence);
  const previous = await repo.findOneBy({ id: terminal });
  if (previous) {
    if (previous.phase === phase && previous.receiptHash === receiptHash) return;
    throw Error('Conflicting release outcome');
  }
  // Both outcomes use the same primary key. A conflicting concurrent
  // acknowledgement must never replace a previously observed result.
  await repo.insert({ ...id, id: terminal, phase, receiptHash, recordedAt: Date.now() });
}

// A queued item and its first dispatch are separate facts. Queue admission
// can be committed long before a worker claims it. Only the same release can
// claim it, and an expired lease must never turn a lost response into a retry.
export function journalEnabled() {
  const binding = configuredReleaseEffectRuntimeBinding();
  return binding.managedPooledCloud === true || binding.cohortEpoch !== undefined;
}
export type QueueSource = 'config_runtime_reconciliation' | 'engine_backstop_sync';
export async function admitQueued(manager: EntityManager, source: QueueSource, task: string) {
  return insertIntent(manager, source, 'queued/' + task);
}
export async function claimQueued(manager: EntityManager, source: QueueSource, task: string) {
  const queued = identity(configuredReleaseEffectRuntimeBinding(), source, 'queued/' + task);
  if (!queued) return;
  const repo = manager.getRepository(ReleaseEffectEntry);
  const intent = await repo.findOneBy({ id: rowId(queued, 'intent') });
  if (!intent || intent.phase !== 'intent' || intent.operationHash !== queued.operationHash ||
      intent.releaseId !== queued.releaseId || intent.sourceId !== source ||
      Number(intent.cohortEpoch) !== queued.cohortEpoch) throw Error('Task requires release reconciliation');
  await insertIntent(manager, source, 'dispatch/' + task);
}
export async function finishQueued(manager: EntityManager, source: QueueSource, task: string, completedAt: number) {
  if (!manager.queryRunner?.isTransactionActive && configuredReleaseEffectRuntimeBinding().cohortEpoch) {
    throw Error('Completion requires a transaction');
  }
  for (const prefix of ['dispatch/', 'queued/']) {
    await acknowledgeClaim(manager, source, prefix + task, JSON.stringify([task, completedAt]));
  }
}

export async function acknowledgeClaim(manager: EntityManager, sourceId: JournalSource, key: string, receipt: string) {
  const id = identity(configuredReleaseEffectRuntimeBinding(), sourceId, key);
  if (id) await appendResult(manager, id, 'confirmed', receipt);
}

export class ReleaseEffectJournal {
  constructor(
    private readonly database: () => Promise<DataSource> = () => getDataSource(),
    private readonly binding: () => ReleaseEffectRuntimeBindingV1 = () => configuredReleaseEffectRuntimeBinding(),
  ) {}

  async begin(sourceId: JournalSource, key: string = randomUUID()) {
    const runtime = this.binding();
    if (!identity(runtime, sourceId, key)) return null;
    const db = await this.database();
    const id = await db.transaction(manager => insertIntent(manager, sourceId, key, runtime));
    if (!id) throw Error('Release operation missing');
    return Object.freeze({
      operation: id.operationHash,
      confirm: (evidence: string) => appendResult(db.manager, id, 'confirmed', evidence),
    });
  }

  async run<T>(sourceId: JournalSource, dispatch: () => Promise<T>,
    terminal: (value: T) => string | undefined, key?: string): Promise<T> {
    const pending = await this.begin(sourceId, key);
    const value = await dispatch();
    if (pending) {
      const evidence = terminal(value);
      if (evidence) await pending.confirm(evidence);
    }
    return value;
  }
}
export const releaseJournal = new ReleaseEffectJournal();

// Independent reads for the private controller. Membership is reconciled
// against the native controller inventory, never against process count alone.
export async function readJournal(manager: EntityManager, releaseId: string, cohortEpoch: number) {
  const entries = manager.getRepository(ReleaseEffectEntry);
  const totals = new Map<string, number>(journalSources.map(k => [k, 0]));
  const admitted = new Map<string, number>(totals);
  const accumulator = createHash('sha256').update(JSON.stringify([releaseId, cohortEpoch]));
  const matches = (row: ReleaseEffectEntry) => rowId({
    releaseId, cohortEpoch, sourceId: row.sourceId as JournalSource, operationHash: row.operationHash,
  }, 'intent');
  let cursor = '';
  for (;;) {
    const batch = await entries.createQueryBuilder('entry')
      .where('entry.releaseId = :releaseId', { releaseId })
      .andWhere('entry.id > :cursor', { cursor })
      .orderBy('entry.id', 'ASC').take(500).getMany();
    const terminalKeys = batch.filter(row => row.phase !== 'intent').map(matches);
    // A terminal for an unrelated operation must never cancel an open intent.
    const parents = terminalKeys.length ? await entries.findBy({
      id: In(terminalKeys), releaseId, cohortEpoch, phase: 'intent',
    }) : [];
    if (parents.length !== terminalKeys.length) throw Error('Release outcome without intent');
    for (const row of batch) {
      const id = { releaseId, cohortEpoch, sourceId: row.sourceId as JournalSource, operationHash: row.operationHash };
      if (row.releaseId !== releaseId || !Number.isSafeInteger(Number(row.recordedAt)) || Number(row.recordedAt) < 0
          || !totals.has(row.sourceId) || Number(row.cohortEpoch) !== cohortEpoch || !digest.test(row.operationHash)
          || row.id !== rowId(id, row.phase === 'intent' ? 'intent' : 'terminal')) throw Error('Invalid release record');
      cursor = row.id;
      if (row.phase === 'intent') {
        if (row.receiptHash !== null) throw Error('Invalid release intent');
        admitted.set(row.sourceId, admitted.get(row.sourceId)! + 1);
        totals.set(row.sourceId, totals.get(row.sourceId)! + 1);
      } else {
        if (!['confirmed','rejected'].includes(row.phase) || !digest.test(row.receiptHash ?? '')) {
          throw Error('Invalid release outcome');
        }
        totals.set(row.sourceId, totals.get(row.sourceId)! - 1);
      }
      accumulator.update(JSON.stringify([row.id, row.phase, row.receiptHash, Number(row.recordedAt)]));
    }
    if (batch.length < 500) break;
  }
  if ([...totals.values()].some(n => n < 0)) throw Error('Release outcome without intent');
  return { admitted: Object.fromEntries(admitted), outstanding: Object.fromEntries(totals), digest: accumulator.digest('hex') };
}
