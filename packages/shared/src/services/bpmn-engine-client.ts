import { releaseJournal } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectJournal.js';
import { MAX_VARIABLE_WIRE_BYTES, VariableStream, variableRead } from './variable-binary-stream.js'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fetch, Response } from 'undici'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { AppError, Errors } from '@enterpriseglue/shared/interfaces/middleware/errorHandler.js'
import { secretResolver } from './platform-admin/SecretResolver.js'
import { blindIndex } from './encryption.js'
import { getBpmnEngineRequestContext } from './bpmn-engine-request-context.js'
import { logAudit } from './audit.js'
import type {
  Batch,
  BatchStatistics,
  ProcessInstance,
  ProcessInstanceCount,
  ActivityInstance,
  HistoricActivityInstance,
  HistoricTaskInstance,
  HistoricVariableInstance,
  HistoricDecisionInstance,
  UserOperationLogEntry,
  Deployment,
  Task,
  TaskCount,
  TaskForm,
  ExternalTask,
  Job,
  JobDefinition,
  DecisionDefinition,
  DecisionDefinitionXml,
  DecisionResult,
  Metric,
  MetricResult,
  EngineVersion,
  MigrationPlan,
  MigrationPlanValidationReport,
  DeleteProcessInstancesRequest,
  SuspendProcessInstancesRequest,
  SetJobRetriesAsyncRequest,
  GenerateMigrationPlanRequest,
  ValidateMigrationPlanRequest,
  ExecuteMigrationRequest,
  ClaimTaskRequest,
  SetAssigneeRequest,
  CompleteTaskRequest,
  FetchAndLockRequest,
  CompleteExternalTaskRequest,
  ExternalTaskFailureRequest,
  ExternalTaskBpmnErrorRequest,
  ExtendLockRequest,
  SetRetriesRequest,
  SetJobRetriesRequest,
  SetSuspensionStateRequest,
  SetDuedateRequest,
  EvaluateDecisionRequest,
  CorrelateMessageRequest,
  MessageCorrelationResult,
  DeliverSignalRequest,
  ModifyProcessInstanceRequest,
  RestartProcessInstanceRequest,
  CamundaVariables,
} from '@enterpriseglue/shared/types/bpmn-engine-api.js'

type EngineAuthType = 'none' | 'basic' | 'bearer' | 'oauth2-client-credentials'

type EngineCfg = {
  id: string;
  baseUrl: string;
  connectionMode: 'direct' | 'customer_sidecar';
  authType: EngineAuthType;
  username?: string | null;
  passwordEnc?: string | null;
  oauthTokenUrl?: string | null;
  oauthScopes?: string | null;
  oauthAudience?: string | null;
}

export type EngineCredentialInput = {
  authType?: string | null;
  username?: string | null;
  passwordEnc?: string | null;
};

export type EngineConnectionInput = EngineCredentialInput & {
  id?: string | null;
  baseUrl: string;
  connectionMode?: string | null;
  oauthTokenUrl?: string | null;
  oauthScopes?: string | null;
  oauthAudience?: string | null;
};

export type EngineTransportDiagnostics = {
  connectionMode: 'direct' | 'customer_sidecar';
  upstreamHop: 'enterpriseglue_to_engine' | 'enterpriseglue_to_sidecar';
  endpointAuthentication: EngineAuthType;
  downstreamAuthentication: 'not_applicable' | 'customer_managed';
  attempts?: number;
  timeoutMs?: number;
};

export type ResolvedBpmnEngineConnection = {
  url: string;
  headers: Record<string, string>;
  diagnostics: EngineTransportDiagnostics;
};

export type BpmnEngineRequestOptions = {
  engineId?: string;
  method?: string;
  path?: string;
  contentType?: string | null;
  timeoutMs?: number;
  retry?: 'safe_read' | 'never';
};

export type BpmnEngineFetchResult = {
  response: Awaited<ReturnType<typeof fetch>>;
  diagnostics: EngineTransportDiagnostics;
};

const DEFAULT_ENGINE_REQUEST_TIMEOUT_MS = 10_000
const MAX_ENGINE_REQUEST_TIMEOUT_MS = 60_000
export const MAX_ENGINE_RESPONSE_BYTES = 5 * 1024 * 1024
const TRANSIENT_ENGINE_STATUSES = new Set([429, 502, 503, 504])

/**
 * Production engine connections are an SSRF-sensitive outbound boundary. The
 * allowlist intentionally contains host names only: ports and paths remain
 * engine-specific, while an exact host or `*.suffix` entry gives operations a
 * small, reviewable network policy. Development and test installations retain
 * their existing local-engine ergonomics unless enforcement is opted in.
 */
function isEngineEndpointPolicyEnforced(): boolean {
  if (process.env.NODE_ENV === 'production') return true
  if (process.env.EG_ENFORCE_ENGINE_ENDPOINT_POLICY === 'true') return true
  if (process.env.EG_ENFORCE_ENGINE_ENDPOINT_POLICY === 'false') return false
  return false
}

function isInsecureEngineHttpAllowed(): boolean {
  return process.env.EG_ALLOW_INSECURE_ENGINE_HTTP === 'true'
}

function engineEndpointAllowedHosts(): string[] {
  return (process.env.EG_ENGINE_ALLOWED_HOSTS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean)
}

function isAllowedEngineEndpointHost(host: string, allowedHosts: string[]): boolean {
  const normalizedHost = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return allowedHosts.some((pattern) => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2)
      const labels = suffix.split('.')
      // Keep wildcards below a narrow organizational suffix. This rejects
      // public or multi-tenant boundaries such as *.com, *.co.uk,
      // *.github.io, *.appspot.com, and *.cloudfront.net.
      const narrowSuffix = labels.length >= 3
        && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
      return narrowSuffix && normalizedHost.endsWith(`.${suffix}`)
    }
    if (pattern.includes('*')) return false
    return normalizedHost === pattern
  })
}

function isConfiguredManagedInternalEngineEndpoint(url: URL): boolean {
  const suffix = (process.env.EG_MANAGED_ENGINE_INTERNAL_DNS_SUFFIX || '')
    .trim().toLowerCase().replace(/^\.+|\.+$/g, '')
  const normalizedHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!suffix || !normalizedHost.endsWith(`.${suffix}`)) return false
  const serviceName = normalizedHost.slice(0, -(suffix.length + 1))
  return /^egme-[a-f0-9]{40}$/.test(serviceName)
    && url.protocol === 'http:'
    && url.port === '8081'
    && url.pathname === '/engine-rest'
    && !url.search
    && !url.hash
}

export function isManagedEngineInternalEndpointUrl(rawUrl: string): boolean {
  try { return isConfiguredManagedInternalEngineEndpoint(new URL(rawUrl)) }
  catch { return false }
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return null
  const values = parts.map(Number)
  return values.some((value) => value < 0 || value > 255) ? null : values
}

function isPrivateIpv4Literal(host: string): boolean {
  const octets = parseIpv4(host)
  if (!octets) return false
  const [first, second] = octets
  return first === 0 || first === 10 || first === 127
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 198 && (second === 18 || second === 19))
    || first >= 224
}

function ipv4MappedIpv6Octets(host: string): number[] | null {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (!normalized.startsWith('::ffff:')) return null
  const tail = normalized.slice('::ffff:'.length)
  const dotted = parseIpv4(tail)
  if (dotted) return dotted
  const groups = tail.split(':')
  if (groups.length !== 2 || groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null
  const high = Number.parseInt(groups[0], 16)
  const low = Number.parseInt(groups[1], 16)
  return [high >> 8, high & 0xff, low >> 8, low & 0xff]
}

function isPrivateEngineHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const mapped = ipv4MappedIpv6Octets(normalized)
  return normalized === 'localhost' || normalized === 'host.docker.internal' || normalized.endsWith('.local')
    || (!normalized.includes('.') && !normalized.includes(':'))
    || isPrivateIpv4Literal(normalized)
    || normalized === '::' || normalized === '::1' || normalized.startsWith('fe80:')
    || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('ff')
    || (mapped !== null && isPrivateIpv4Literal(mapped.join('.')))
}

function isEngineMetadataHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const mapped = ipv4MappedIpv6Octets(normalized)
  return normalized === 'metadata' || normalized === 'metadata.google.internal'
    || normalized === '169.254.169.254' || normalized === 'fd00:ec2::254'
    || mapped?.join('.') === '169.254.169.254'
}

const variableStreams = new WeakMap<object, VariableStream>()

async function boundEngineResponseBody(
  response: Awaited<ReturnType<typeof fetch>>,
  input: { method: string; path: string; connectionMode: 'direct' | 'customer_sidecar' },
): Promise<Awaited<ReturnType<typeof fetch>>> {
  const selection = variableRead.getStore()
  const shape = selection && variableResponseShape(input.path.split('?')[0])
  const stream = shape && selection && input.method === 'GET' && response.ok &&
    response.headers?.get?.('content-type')?.includes('application/json')
    ? new VariableStream(selection, MAX_ENGINE_RESPONSE_BYTES, shape === 'item' ? 1 : 2) : undefined
  const wireLimit = stream ? MAX_VARIABLE_WIRE_BYTES : MAX_ENGINE_RESPONSE_BYTES
  const declaredResponseBytes = Number(response.headers?.get?.('content-length'))
  if (Number.isSafeInteger(declaredResponseBytes) && declaredResponseBytes > wireLimit) {
    await response.body?.cancel().catch(() => undefined)
    throw new BpmnEngineResponseTooLargeError({
      ...input,
      maxResponseBytes: wireLimit,
    })
  }
  const body = response.body
  if (!body) return response
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let receivedBytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      receivedBytes += value.byteLength
      const budget = stream && selection?.budget
      if (budget) budget.wire += value.byteLength
      if ((budget?.wire ?? receivedBytes) > wireLimit) {
        await reader.cancel().catch(() => undefined)
        throw new BpmnEngineResponseTooLargeError({
          ...input,
          maxResponseBytes: wireLimit,
        })
      }
      if (stream) stream.push(value)
      else chunks.push(value)
    }
  } catch (error) {
    if (!stream || error instanceof AppError) throw error
    await reader.cancel().catch(() => undefined)
    if (error instanceof RangeError) throw new BpmnEngineResponseTooLargeError({ ...input, maxResponseBytes: MAX_ENGINE_RESPONSE_BYTES })
    throw new BpmnEngineMalformedResponseError(input)
  } finally {
    reader.releaseLock()
  }
  let bytes: Buffer
  try { bytes = stream ? stream.finish() : Buffer.concat(chunks) }
  catch { throw new BpmnEngineMalformedResponseError(input) }
  const bounded = new Response(bytes, {
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers.entries()),
  })
  if (stream) variableStreams.set(bounded, stream)
  return bounded
}

function boundedTimeoutMs(value?: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ENGINE_REQUEST_TIMEOUT_MS
  return Math.max(100, Math.min(MAX_ENGINE_REQUEST_TIMEOUT_MS, Math.trunc(value!)))
}

export function describeBpmnEngineTransport(input: EngineCredentialInput & { connectionMode?: string | null }): EngineTransportDiagnostics {
  const connectionMode = input.connectionMode === 'customer_sidecar' ? 'customer_sidecar' : 'direct'
  const endpointAuthentication = (input.authType || (input.username ? 'basic' : 'none')) as EngineAuthType
  return {
    connectionMode,
    upstreamHop: connectionMode === 'customer_sidecar' ? 'enterpriseglue_to_sidecar' : 'enterpriseglue_to_engine',
    endpointAuthentication,
    downstreamAuthentication: connectionMode === 'customer_sidecar' ? 'customer_managed' : 'not_applicable',
  }
}

/** Shared credential projection for all EnterpriseGlue-to-endpoint calls. */
export function buildEngineCredentialHeaders(input: EngineCredentialInput): Record<string, string> {
  const authType = (input.authType || (input.username ? 'basic' : 'none')) as EngineAuthType;
  const password = secretResolver.resolveStored(input.passwordEnc);
  if (authType === 'basic' && input.username) {
    const token = Buffer.from(`${input.username}:${password || ''}`).toString('base64');
    return { Authorization: `Basic ${token}` };
  }
  if (authType === 'bearer' && password) {
    return { Authorization: `Bearer ${password}` };
  }
  return {};
}

type OAuthTokenCacheEntry = {
  token: string;
  expiresAt: number;
}

const oauthTokenCache = new Map<string, OAuthTokenCacheEntry>()

function isLoopbackEngineHost(raw: string): boolean {
  try {
    const host = new URL(raw).hostname
    return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\./.test(host)
  } catch {
    return false
  }
}

function isDockerRuntime(): boolean {
  if (process.env.EG_RUNTIME_MODE === 'docker') return true
  if (process.env.EG_RUNTIME_MODE === 'host') return false
  return existsSync('/.dockerenv')
}

function shouldRewriteDockerLoopbackEngineUrls(): boolean {
  if (process.env.EG_REWRITE_DOCKER_LOOPBACK_ENGINE_URLS === 'true') return true
  if (process.env.EG_REWRITE_DOCKER_LOOPBACK_ENGINE_URLS === 'false') return false
  if (process.env.NODE_ENV === 'test') return false
  return isDockerRuntime()
}

export function validateBpmnEngineEndpointUrl(rawUrl: string, label = 'Engine endpoint URL'): URL {
  return validateEngineEndpointUrl(rawUrl, label)
}

function isManagedRestRequest(url: URL, base: URL): boolean {
  if (url.origin !== base.origin || url.username || url.password || url.hash) return false
  if (url.pathname !== base.pathname && !url.pathname.startsWith(`${base.pathname}/`)) return false
  // Do not allow another URL decoder or servlet path-parameter normalization
  // to turn an apparently scoped resource into a different path.
  if (/%(?:2f|5c|25)/i.test(url.pathname)) return false
  try {
    const path = decodeURIComponent(url.pathname)
    return !/[\u0000-\u001f\u007f\\]/.test(path)
      && !path.split('/').some((segment) => ['.', '..'].includes(segment.split(';')[0]))
  } catch { return false }
}

function validateEngineEndpointUrl(rawUrl: string, label: string, managedBase?: URL): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw Errors.validation(`${label} is invalid`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Errors.validation(`${label} must use HTTP or HTTPS`)
  }
  if (parsed.username || parsed.password) {
    throw Errors.validation(`${label} must not include embedded credentials`)
  }
  if (managedBase && !isManagedRestRequest(parsed, managedBase)) {
    throw Errors.validation('Managed engine request must remain within the approved REST endpoint')
  }
  if (isEngineEndpointPolicyEnforced()) {
    if (parsed.protocol !== 'https:' && !isInsecureEngineHttpAllowed()) {
      throw Errors.validation(`${label} must use HTTPS when endpoint policy is enforced`)
    }
    const allowedHosts = engineEndpointAllowedHosts()
    if (isEngineMetadataHost(parsed.hostname)) {
      throw Errors.validation(`${label} host is not permitted by endpoint policy`)
    }
    const privateHost = isPrivateEngineHost(parsed.hostname)
    if (privateHost && process.env.EG_ENGINE_ALLOW_PRIVATE_HOSTS !== 'true') {
      throw Errors.validation(`${label} host is private; set EG_ENGINE_ALLOW_PRIVATE_HOSTS=true and add the exact reviewed host to the allowlist`)
    }
    const normalizedHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    const managedInternalHost = isConfiguredManagedInternalEngineEndpoint(parsed)
      || (managedBase !== undefined && isManagedRestRequest(parsed, managedBase))
    if (privateHost && !allowedHosts.some((entry) => !entry.startsWith('*.') && entry === normalizedHost)
      && !(managedInternalHost && isAllowedEngineEndpointHost(normalizedHost, allowedHosts))) {
      throw Errors.validation(`${label} private host must have an exact endpoint-policy allowlist entry`)
    }
    if (!privateHost && !isAllowedEngineEndpointHost(parsed.hostname, allowedHosts)) {
      throw Errors.validation(`${label} host is not permitted by endpoint policy`)
    }
  }
  return parsed
}

export function resolveBpmnEngineRequestUrl(baseUrl: string, path = ''): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) {
    throw Errors.validation('Engine request path must be relative to the configured endpoint')
  }
  // Registration keeps its exact base-URL contract. Only this request builder
  // may extend a separately validated managed base to REST resources/queries.
  const managedBase = isManagedEngineInternalEndpointUrl(baseUrl)
    ? validateBpmnEngineEndpointUrl(baseUrl) : undefined
  const rawUrl = baseUrl.replace(/\/$/, '') + path
  const parsed = validateEngineEndpointUrl(rawUrl, 'Engine endpoint URL', managedBase)
  if (!shouldRewriteDockerLoopbackEngineUrls() || !isLoopbackEngineHost(rawUrl)) return rawUrl

  parsed.hostname = 'host.docker.internal'
  return validateBpmnEngineEndpointUrl(parsed.toString(), 'Engine endpoint URL').toString()
}

async function getEngine(engineId: string): Promise<EngineCfg> {
  if (!engineId) throw Errors.validation('engineId is required')
  const dataSource = await getDataSource()
  const engineRepo = dataSource.getRepository(Engine)
  const row = await engineRepo.findOneBy({ id: engineId })
  if (!row || !row.baseUrl || row.lifecycleStatus === 'decommissioned') throw Errors.engineNotFound(engineId)

  const engineRow = row as Engine & {
    authType?: string;
    passwordEnc?: string;
    username?: string;
    oauthTokenUrl?: string | null;
    oauthScopes?: string | null;
    oauthAudience?: string | null;
  }
  const authType = (engineRow.authType || (engineRow.username ? 'basic' : 'none')) as EngineAuthType
  return {
    id: engineId,
    baseUrl: String(row.baseUrl),
    connectionMode: row.connectionMode === 'customer_sidecar' ? 'customer_sidecar' : 'direct',
    authType,
    username: engineRow.username || null,
    passwordEnc: engineRow.passwordEnc || null,
    oauthTokenUrl: engineRow.oauthTokenUrl || null,
    oauthScopes: engineRow.oauthScopes || null,
    oauthAudience: engineRow.oauthAudience || null,
  }
}

function inferOperationClass(method: string, path: string): string {
  const normalizedMethod = method.toUpperCase()
  const normalizedPath = path.startsWith('http') ? new URL(path).pathname : path
  if (/\/authorization(?:\/|$)/.test(normalizedPath)) return 'engine.native_authorization.backstop'
  if (normalizedMethod === 'GET') return 'engine.read'
  if (normalizedMethod === 'POST' && /^\/(?:history\/)?process-instance(?:\/count)?(?:\?|$)|^\/history\/activity-instance(?:\?|$)/.test(normalizedPath)) return 'engine.read'
  if (normalizedPath.includes('/deployment')) return 'engine.deploy'
  if (normalizedPath.includes('/task/')) return 'engine.task.mutate'
  if (normalizedPath.includes('/job') || normalizedPath.includes('/job-definition')) return 'engine.job.mutate'
  if (normalizedPath.includes('/batch')) return 'engine.batch.admin'
  if (normalizedPath.includes('/process-instance') || normalizedPath.includes('/process-definition')) return 'engine.instance.mutate'
  return 'engine.admin'
}

/**
 * EnterpriseGlue authorization has already succeeded when this error is
 * produced. Keep the upstream response distinct from a local authorization
 * denial and avoid exposing engine URLs or response bodies to callers.
 */
export class BpmnEngineOperationError extends AppError {
  readonly #allowedReads?: string[]

  constructor(input: { method: string; path: string; status: number; connectionMode?: 'direct' | 'customer_sidecar'; allow?: string | null }) {
    super(
      'ENGINE_OPERATION_REJECTED',
      'The engine rejected the requested operation',
      502,
      {
        engineStatus: input.status,
        operationClass: inferOperationClass(input.method, input.path),
        ...(input.connectionMode === 'customer_sidecar' ? { connectionMode: input.connectionMode } : {}),
      },
    )
    // Keep only known verbs. Never expose the raw Allow header in error details.
    this.#allowedReads = input.allow?.split(',').map(value => value.trim()).filter(value => value === 'GET' || value === 'POST')
  }

  rejectedMethodAllows(method: 'GET' | 'POST') {
    return [405, 501].includes(this.details?.engineStatus) && (this.#allowedReads?.includes(method) ?? true)
  }
}

/** A bounded upstream response could be read but was not valid for its declared format. */
export class BpmnEngineMalformedResponseError extends AppError {
  constructor(input: { method: string; path: string; connectionMode: 'direct' | 'customer_sidecar' }) {
    super(
      'ENGINE_MALFORMED_RESPONSE',
      'The engine returned a malformed response',
      502,
      {
        operationClass: inferOperationClass(input.method, input.path),
        connectionMode: input.connectionMode,
      },
    )
  }
}

async function resolveOAuthClientCredentialsToken(cfg: EngineCfg): Promise<string> {
  if (!cfg.oauthTokenUrl) throw Errors.validation('OAuth2 token URL is required for engine client credentials auth')
  if (!cfg.username) throw Errors.validation('OAuth2 client id is required for engine client credentials auth')
  const password = secretResolver.resolveStored(cfg.passwordEnc)
  if (!password) throw Errors.validation('OAuth2 client secret is required for engine client credentials auth')

  const cacheKey = [
    cfg.id,
    cfg.baseUrl,
    cfg.oauthTokenUrl,
    cfg.username,
    cfg.oauthScopes || '',
    cfg.oauthAudience || '',
    blindIndex('engine-oauth-client-secret-v1', password),
  ].join('\n')
  const cached = oauthTokenCache.get(cacheKey)
  const now = Date.now()
  if (cached && cached.expiresAt > now + 30_000) return cached.token

  const body = new URLSearchParams()
  body.set('grant_type', 'client_credentials')
  body.set('client_id', cfg.username)
  body.set('client_secret', password)
  if (cfg.oauthScopes) body.set('scope', cfg.oauthScopes)
  if (cfg.oauthAudience) body.set('audience', cfg.oauthAudience)
  const tokenUrl = validateBpmnEngineEndpointUrl(cfg.oauthTokenUrl, 'OAuth2 token URL').toString()

  let response: Awaited<ReturnType<typeof fetch>>
  try {
    response = await fetch(tokenUrl, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(DEFAULT_ENGINE_REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw Errors.authFailed('Engine OAuth2 token request failed')
  }
  const boundedResponse = await boundEngineResponseBody(response, {
    method: 'POST',
    path: '/oauth2/token',
    connectionMode: cfg.connectionMode,
  })
  if (!boundedResponse.ok) {
    await boundedResponse.body?.cancel().catch(() => undefined)
    throw Errors.authFailed(`Engine OAuth2 token request failed with status ${boundedResponse.status}`)
  }

  const payload = await boundedResponse.json() as { access_token?: unknown; expires_in?: unknown }
  if (
    typeof payload.access_token !== 'string'
    || payload.access_token.length === 0
    || payload.access_token.length > 16 * 1024
    || /[\r\n]/.test(payload.access_token)
  ) {
    throw Errors.authFailed('Engine OAuth2 token response did not include a valid access token')
  }

  const expiresInSeconds = typeof payload.expires_in === 'number'
    && Number.isFinite(payload.expires_in)
    && payload.expires_in > 0
    ? Math.min(Math.max(Math.floor(payload.expires_in), 60), 3600)
    : 300
  const expiresInMs = expiresInSeconds * 1000
  oauthTokenCache.set(cacheKey, { token: payload.access_token, expiresAt: now + expiresInMs })
  return payload.access_token
}

export async function resolveBpmnEngineConnection(
  input: EngineConnectionInput,
  request: BpmnEngineRequestOptions = {},
): Promise<ResolvedBpmnEngineConnection> {
  const engineId = request.engineId || input.id || 'unknown'
  const method = request.method || 'GET'
  const path = request.path || ''
  const diagnostics = describeBpmnEngineTransport(input)
  const { connectionMode, endpointAuthentication: authType } = diagnostics
  const h: Record<string, string> = { ...buildEngineCredentialHeaders(input) }
  if (request.contentType !== null) h['Content-Type'] = request.contentType || 'application/json'
  if (authType === 'oauth2-client-credentials') {
    h['Authorization'] = `Bearer ${await resolveOAuthClientCredentialsToken({
      id: String(input.id || engineId),
      baseUrl: input.baseUrl,
      connectionMode,
      authType,
      username: input.username,
      passwordEnc: input.passwordEnc,
      oauthTokenUrl: input.oauthTokenUrl,
      oauthScopes: input.oauthScopes,
      oauthAudience: input.oauthAudience,
    })}`
  }

  const requestContext = getBpmnEngineRequestContext()
  h['X-EnterpriseGlue-Request-Id'] = requestContext?.requestId || randomUUID()
  if (requestContext?.userId) h['X-EnterpriseGlue-User-Id'] = requestContext.userId
  if (requestContext?.tenantId) h['X-EnterpriseGlue-Tenant-Id'] = requestContext.tenantId
  if (requestContext?.tenantSlug) h['X-EnterpriseGlue-Tenant-Slug'] = requestContext.tenantSlug
  h['X-EnterpriseGlue-Engine-Id'] = requestContext?.engineId || engineId
  h['X-EnterpriseGlue-Operation-Class'] = inferOperationClass(method, path)

  return {
    url: resolveBpmnEngineRequestUrl(input.baseUrl, path),
    headers: h,
    diagnostics,
  }
}

/**
 * Executes all persisted-engine HTTP calls through one bounded transport.
 * Only safe reads retry, and thrown errors never contain endpoint URLs,
 * credentials, or upstream response bodies.
 */
export async function fetchBpmnEngineEndpoint(
  input: EngineConnectionInput,
  request: BpmnEngineRequestOptions = {},
  init: Parameters<typeof fetch>[1] = {},
): Promise<BpmnEngineFetchResult> {
  const method = String(request.method || init?.method || 'GET').toUpperCase()
  const retry = request.retry || (method === 'GET' ? 'safe_read' : 'never')
  const maxAttempts = retry === 'safe_read' && method === 'GET' ? 2 : 1
  const timeoutMs = boundedTimeoutMs(request.timeoutMs)
  const connection = await resolveBpmnEngineConnection(input, { ...request, method })

  const effect = ['GET', 'HEAD', 'OPTIONS'].includes(method) ? null : await releaseJournal.beginInline('engine_api_mutation',
    [getBpmnEngineRequestContext()?.tenantId, request.engineId || input.id, method, new URL(connection.url).pathname])
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response: Awaited<ReturnType<typeof fetch>>
    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs)
      const callerSignal = init?.signal
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
      response = await fetch(connection.url, {
        ...init,
        method,
        redirect: 'error',
        headers: { ...connection.headers, ...(init?.headers || {}),
          ...(effect ? { 'X-EnterpriseGlue-Operation': effect.operation } : {}) },
        signal,
      })
    } catch {
      if (attempt < maxAttempts) continue
      throw new BpmnEngineTransportError({
        method,
        path: request.path || '',
        attempts: attempt,
        timeoutMs,
        connectionMode: connection.diagnostics.connectionMode,
      })
    }

    if (attempt < maxAttempts && TRANSIENT_ENGINE_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => undefined)
      continue
    }
    const bounded = await boundEngineResponseBody(response, {
      method,
      path: request.path || '',
      connectionMode: connection.diagnostics.connectionMode,
    })
    if (effect && bounded.ok && bounded.status !== 202) {
      await effect.confirm(JSON.stringify([effect.operation, bounded.status, bounded.headers.get('x-request-id')]))
    }
    return {
      response: bounded,
      diagnostics: { ...connection.diagnostics, attempts: attempt, timeoutMs },
    }
  }

  throw new BpmnEngineTransportError({
    method,
    path: request.path || '',
    attempts: maxAttempts,
    timeoutMs,
    connectionMode: connection.diagnostics.connectionMode,
  })
}

export class BpmnEngineTransportError extends AppError {
  constructor(input: { method: string; path: string; attempts: number; timeoutMs: number; connectionMode: 'direct' | 'customer_sidecar' }) {
    super(
      'ENGINE_TRANSPORT_UNAVAILABLE',
      'The engine endpoint is unavailable',
      502,
      {
        operationClass: inferOperationClass(input.method, input.path),
        attempts: input.attempts,
        timeoutMs: input.timeoutMs,
        connectionMode: input.connectionMode,
      },
    )
  }
}

export class BpmnEngineResponseTooLargeError extends AppError {
  constructor(input: { method: string; path: string; maxResponseBytes: number; connectionMode: 'direct' | 'customer_sidecar' }) {
    super(
      'ENGINE_RESPONSE_TOO_LARGE',
      'The engine response exceeded the allowed size',
      502,
      {
        operationClass: inferOperationClass(input.method, input.path),
        maxResponseBytes: input.maxResponseBytes,
        connectionMode: input.connectionMode,
      },
    )
  }
}

type BpmnEngineAuditResult = 'succeeded' | 'operation_rejected' | 'transport_unavailable' | 'malformed_response' | 'response_too_large' | 'failed'

function bpmnEngineAuditResult(error?: unknown): BpmnEngineAuditResult {
  if (!(error instanceof AppError)) return error ? 'failed' : 'succeeded'
  switch (error.code) {
    case 'ENGINE_OPERATION_REJECTED': return 'operation_rejected'
    case 'ENGINE_TRANSPORT_UNAVAILABLE': return 'transport_unavailable'
    case 'ENGINE_MALFORMED_RESPONSE': return 'malformed_response'
    case 'ENGINE_RESPONSE_TOO_LARGE': return 'response_too_large'
    default: return 'failed'
  }
}

/**
 * Records only stable EnterpriseGlue lineage and sanitized outcome classes.
 * It deliberately omits endpoint URLs, request payloads, credentials, and all
 * customer-owned downstream sidecar material.
 */
async function auditBpmnEngineOperation(input: {
  engineId: string;
  method: string;
  path: string;
  connectionMode: 'direct' | 'customer_sidecar';
  error?: unknown;
}): Promise<void> {
  const context = getBpmnEngineRequestContext()
  if (!context?.userId || !context.actionId) return

  const appError = input.error instanceof AppError ? input.error : null
  await logAudit({
    tenantId: context.tenantId,
    userId: context.userId,
    action: 'engine.operation',
    resourceType: 'engine',
    resourceId: input.engineId,
    details: {
      requestId: context.requestId,
      authorizedActionId: context.actionId,
      projectId: context.projectId || null,
      operationClass: inferOperationClass(input.method, input.path),
      method: input.method,
      connectionMode: input.connectionMode,
      result: bpmnEngineAuditResult(input.error),
      ...(appError?.code ? { errorCode: appError.code } : {}),
      ...(typeof appError?.details?.engineStatus === 'number' ? { engineStatus: appError.details.engineStatus } : {}),
    },
  })
}

async function decodeBpmnEngineResponse<T>(
  response: Awaited<ReturnType<typeof fetch>>,
  input: { method: string; path: string; connectionMode: 'direct' | 'customer_sidecar' },
): Promise<T> {
  try {
    const contentType = response.headers.get('content-type') || ''
    if (contentType.includes('application/json')) return await response.json() as T
    return await response.text() as T
  } catch {
    throw new BpmnEngineMalformedResponseError(input)
  }
}

function variableResponseShape(path: string): 'map' | 'item' | 'list' | null {
  if (/^\/(?:history\/)?variable-instance\/count$/.test(path)) return null
  if (/^\/(?:process-instance|execution|task)\/[^/]+\/(?:variables|localVariables)$/.test(path)) return 'map'
  if (/^\/(?:process-instance|execution|task)\/[^/]+\/(?:variables|localVariables)\/[^/]+$/.test(path)) return 'item'
  if (/^\/(?:history\/)?variable-instance$/.test(path) || path === '/history/detail') return 'list'
  if (/^\/(?:history\/)?variable-instance\/[^/]+$/.test(path)) return 'item'
  return null
}

function decodeJsonVariable(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const variable = value as Record<string, unknown>
  if ((variable.type === 'Json' || variable.variableType === 'Json') && typeof variable.value === 'string') {
    return { ...variable, value: JSON.parse(variable.value) }
  }
  return value
}

async function camundaGetUsingConnection<T = unknown>(engineId: string, cfg: EngineConnectionInput, path: string, params?: Record<string, any>, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  const url = new URL(resolveBpmnEngineRequestUrl(cfg.baseUrl, path))
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue
      if (Array.isArray(v)) v.forEach((vv) => url.searchParams.append(k, String(vv)))
      else url.searchParams.set(k, String(v))
    }
  }
  const queryIndex = path.indexOf('?')
  const variableShape = variableResponseShape(queryIndex >= 0 ? path.slice(0, queryIndex) : path)
  // A JavaScript client needs the serialized JSON, not a Java/Spin object bean.
  // Keep this policy at the shared transport so runtime, task and history reads
  // agree. Decode only native Json values; Java Object payloads stay serialized.
  if (variableShape) url.searchParams.set('deserializeValues', 'false')
  const requestPath = `${queryIndex >= 0 ? path.slice(0, queryIndex) : path}${url.search}`
  const connectionMode = cfg.connectionMode === 'customer_sidecar' ? 'customer_sidecar' : 'direct'
  try {
    const { response: res, diagnostics } = await fetchBpmnEngineEndpoint(cfg, { engineId, method: 'GET', path: requestPath, ...(signal && { retry: 'never' as const }), ...(timeoutMs && { timeoutMs }) }, signal ? { signal } : undefined)
    if (!res.ok) {
      await res.text().catch(() => '')
      throw new BpmnEngineOperationError({ method: 'GET', path, status: res.status, connectionMode: diagnostics.connectionMode, allow: res.headers?.get?.('allow') })
    }
    const decoded = await decodeBpmnEngineResponse<T>(res, { method: 'GET', path, connectionMode: diagnostics.connectionMode })
    let result: unknown = decoded
    try {
      if (variableShape) variableStreams.get(res)?.restore(decoded, variableShape)
      if (variableShape === 'map' && decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
        result = Object.fromEntries(Object.entries(decoded).map(([name, value]) => [name, decodeJsonVariable(value)])) as T
      }
      if (variableShape === 'list' && Array.isArray(decoded)) result = decoded.map(decodeJsonVariable) as T
      if (variableShape === 'item') result = decodeJsonVariable(decoded) as T
    } catch {
      throw new BpmnEngineMalformedResponseError({ method: 'GET', path, connectionMode: diagnostics.connectionMode })
    }
    await auditBpmnEngineOperation({ engineId, method: 'GET', path, connectionMode: diagnostics.connectionMode })
    return result as T
  } catch (error) {
    await auditBpmnEngineOperation({ engineId, method: 'GET', path, connectionMode, error })
    throw error
  }
}

/**
 * Uses an already-authorized persisted connection rather than resolving the
 * engine a second time. This is essential for durable operations that have
 * just loaded the engine through their own data-source boundary.
 */
export async function camundaGetWithConnection<T = unknown>(engine: EngineConnectionInput & { id: string }, path: string, params?: Record<string, any>): Promise<T> {
  return camundaGetUsingConnection<T>(engine.id, engine, path, params)
}

export async function camundaGet<T = unknown>(engineId: string, path: string, params?: Record<string, any>, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  return camundaGetUsingConnection<T>(engineId, await getEngine(engineId), path, params, signal, timeoutMs)
}

async function camundaSendWithConnection<T = unknown>(engineId: string, cfg: EngineConnectionInput, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: any, expectNoContent = false, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  const connectionMode = cfg.connectionMode === 'customer_sidecar' ? 'customer_sidecar' : 'direct'
  try {
    const { response: res, diagnostics } = await fetchBpmnEngineEndpoint(cfg, { engineId, method, path, ...(signal && { retry: 'never' as const }), ...(timeoutMs && { timeoutMs }) }, {
      ...(signal && { signal }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      await res.text().catch(() => '')
      throw new BpmnEngineOperationError({ method, path, status: res.status, connectionMode: diagnostics.connectionMode, allow: res.headers?.get?.('allow') })
    }
    if (expectNoContent && res.status !== 204) {
      await res.text().catch(() => '')
      throw new BpmnEngineMalformedResponseError({ method, path, connectionMode: diagnostics.connectionMode })
    }
    let decoded: T
    if (expectNoContent) {
      try { await res.text() } catch { throw new BpmnEngineMalformedResponseError({ method, path, connectionMode: diagnostics.connectionMode }) }
      decoded = undefined as T
    } else decoded = await decodeBpmnEngineResponse<T>(res, { method, path, connectionMode: diagnostics.connectionMode })
    await auditBpmnEngineOperation({ engineId, method, path, connectionMode: diagnostics.connectionMode })
    return decoded
  } catch (error) {
    await auditBpmnEngineOperation({ engineId, method, path, connectionMode, error })
    throw error
  }
}

/** Sends a mutation through the supplied persisted connection and shared hardened transport. */
export async function camundaSendForConnection<T = unknown>(engine: EngineConnectionInput & { id: string }, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: any): Promise<T> {
  return camundaSendWithConnection<T>(engine.id, engine, method, path, body)
}

async function camundaSend<T = unknown>(engineId: string, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: any): Promise<T> {
  return camundaSendWithConnection<T>(engineId, await getEngine(engineId), method, path, body)
}

export async function camundaPost<T = unknown>(engineId: string, path: string, body?: any, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  return camundaSendWithConnection<T>(engineId, await getEngine(engineId), 'POST', path, body, false, signal, timeoutMs)
}
export const camundaPut =  <T = unknown>(engineId: string, path: string, body?: any) => camundaSend<T>(engineId, 'PUT', path, body)
export const camundaDelete =  <T = unknown>(engineId: string, path: string, body?: any) => camundaSend<T>(engineId, 'DELETE', path, body)
export const camundaPostWithConnection = <T = unknown>(engine: EngineConnectionInput & { id: string }, path: string, body?: any) => camundaSendForConnection<T>(engine, 'POST', path, body)
export const camundaPutWithConnection = <T = unknown>(engine: EngineConnectionInput & { id: string }, path: string, body?: any) => camundaSendForConnection<T>(engine, 'PUT', path, body)
export const camundaDeleteWithConnection = <T = unknown>(engine: EngineConnectionInput & { id: string }, path: string, body?: any) => camundaSendForConnection<T>(engine, 'DELETE', path, body)

// -----------------------------
// Batch: common helpers
// -----------------------------
export const postProcessInstanceDeleteAsync = <T = Batch>(engineId: string, body: DeleteProcessInstancesRequest) => camundaPost<T>(engineId, '/process-instance/delete', body)
export const postProcessInstanceSuspendedAsync = <T = Batch>(engineId: string, body: SuspendProcessInstancesRequest) => camundaPost<T>(engineId, '/process-instance/suspended-async', body)
export const postJobRetriesAsync = <T = Batch>(engineId: string, body: SetJobRetriesAsyncRequest) => camundaPost<T>(engineId, '/job/retries', body)
export const getBatchInfo = <T = Batch>(engineId: string, id: string) => camundaGet<T>(engineId, `/batch/${encodeURIComponent(id)}`)
export async function getBatchStatistics<T = BatchStatistics>(engineId: string, id: string): Promise<T | null> {
  if (!id) return null
  const rows = await camundaGet<Array<T & { id: string }>>(engineId, '/batch/statistics', { batchId: id })
  if (!Array.isArray(rows)) throw new Error('Invalid batch statistics response')
  return rows.find(row => row?.id === id) ?? null
}
export const deleteBatchById = <T = void>(engineId: string, id: string) => camundaDelete<T>(engineId, `/batch/${encodeURIComponent(id)}`)
export const setBatchSuspensionState = <T = void>(engineId: string, id: string, body: SetSuspensionStateRequest) =>
  camundaPut<T>(engineId, `/batch/${encodeURIComponent(id)}/suspended`, body)

// -----------------------------
// Migration helpers
// -----------------------------
export const postMigrationGenerate = <T = MigrationPlan>(engineId: string, body: GenerateMigrationPlanRequest) => camundaPost<T>(engineId, '/migration/generate', body)
export const postMigrationValidate = <T = MigrationPlanValidationReport>(engineId: string, body: ValidateMigrationPlanRequest) => camundaPost<T>(engineId, '/migration/validate', body)
export const postMigrationExecuteAsync = <T = Batch>(engineId: string, body: ExecuteMigrationRequest) => camundaPost<T>(engineId, '/migration/executeAsync', body)
export const postMigrationExecute = <T = void>(engineId: string, body: ExecuteMigrationRequest) => camundaPost<T>(engineId, '/migration/execute', body)

// -----------------------------
// History helpers
// -----------------------------
export const getHistoricActivityInstances = <T = HistoricActivityInstance[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/history/activity-instance', params)
export const getProcessInstanceActivityTree = <T = ActivityInstance>(engineId: string, id: string) => camundaGet<T>(engineId, `/process-instance/${encodeURIComponent(id)}/activity-instances`)
export const getProcessInstanceCount = <T = ProcessInstanceCount>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/process-instance/count', params)
export const postProcessInstanceCount = <T = ProcessInstanceCount>(engineId: string, body?: Record<string, any>) => camundaPost<T>(engineId, '/process-instance/count', body)

// Version/health helpers
export const getEngineVersion = async (engineId: string): Promise<EngineVersion | null> => {
  try {
    const data = await camundaGet<EngineVersion>(engineId, '/version')
    if (data && typeof data === 'object') return data
  } catch {}
  return null
}

// -----------------------------
// Deployment helpers
// -----------------------------
export const getDeployments = <T = Deployment[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/deployment', params)
export const getDeployment = <T = Deployment>(engineId: string, id: string) => camundaGet<T>(engineId, `/deployment/${encodeURIComponent(id)}`)
export const deleteDeployment = async <T = void>(engineId: string, id: string, cascade?: boolean) => {
  const query = cascade ? `?cascade=true` : ''
  return camundaSendWithConnection<T>(engineId, await getEngine(engineId), 'DELETE', `/deployment/${encodeURIComponent(id)}${query}`, undefined, true)
}
export const getProcessDefinitionDiagram = <T = string>(engineId: string, id: string) => camundaGet<T>(engineId, `/process-definition/${encodeURIComponent(id)}/diagram`)

// -----------------------------
// Task helpers
// -----------------------------
export const getTasks = <T = Task[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/task', params)
export const getTask = <T = Task>(engineId: string, id: string) => camundaGet<T>(engineId, `/task/${encodeURIComponent(id)}`)
export const getTaskCount = <T = TaskCount>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/task/count', params)
export const claimTask = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/task/${encodeURIComponent(id)}/claim`, body)
export const unclaimTask = <T = void>(engineId: string, id: string) => camundaPost<T>(engineId, `/task/${encodeURIComponent(id)}/unclaim`)
export const setTaskAssignee = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/task/${encodeURIComponent(id)}/assignee`, body)
export const completeTask = <T = CamundaVariables | void>(engineId: string, id: string, body?: any) => camundaPost<T>(engineId, `/task/${encodeURIComponent(id)}/complete`, body)
export const getTaskVariables = <T = CamundaVariables>(engineId: string, id: string) => camundaGet<T>(engineId, `/task/${encodeURIComponent(id)}/variables`)
export const updateTaskVariables = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/task/${encodeURIComponent(id)}/variables`, body)
export const getTaskForm = <T = TaskForm>(engineId: string, id: string) => camundaGet<T>(engineId, `/task/${encodeURIComponent(id)}/form`)

// -----------------------------
// External task helpers
// -----------------------------
export const fetchAndLockExternalTasks = <T = ExternalTask[]>(engineId: string, body: any) => camundaPost<T>(engineId, '/external-task/fetchAndLock', body)
export const getExternalTasks = <T = ExternalTask[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/external-task', params)
export const completeExternalTask = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/external-task/${encodeURIComponent(id)}/complete`, body)
export const handleExternalTaskFailure = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/external-task/${encodeURIComponent(id)}/failure`, body)
export const handleExternalTaskBpmnError = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/external-task/${encodeURIComponent(id)}/bpmnError`, body)
export const extendExternalTaskLock = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/external-task/${encodeURIComponent(id)}/extendLock`, body)
export const unlockExternalTask = <T = void>(engineId: string, id: string) => camundaPost<T>(engineId, `/external-task/${encodeURIComponent(id)}/unlock`)
export const setExternalTaskRetries = <T = void>(engineId: string, id: string, body: any) => camundaPut<T>(engineId, `/external-task/${encodeURIComponent(id)}/retries`, body)

// -----------------------------
// Message & Signal helpers
// -----------------------------
export const correlateMessage = <T = MessageCorrelationResult[]>(engineId: string, body: any) => camundaPost<T>(engineId, '/message', body)
export const deliverSignal = <T = void>(engineId: string, body: any) => camundaPost<T>(engineId, '/signal', body)

// -----------------------------
// Decision definition helpers
// -----------------------------
export const getDecisionDefinitions = <T = DecisionDefinition[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/decision-definition', params)
export const getDecisionDefinition = <T = DecisionDefinition>(engineId: string, id: string) => camundaGet<T>(engineId, `/decision-definition/${encodeURIComponent(id)}`)
export const getDecisionDefinitionXml = <T = DecisionDefinitionXml>(engineId: string, id: string) => camundaGet<T>(engineId, `/decision-definition/${encodeURIComponent(id)}/xml`)
export const evaluateDecision = <T = DecisionResult[]>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/decision-definition/${encodeURIComponent(id)}/evaluate`, body)

// -----------------------------
// Job helpers
// -----------------------------
export const getJobs = <T = Job[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/job', params)
export const getJob = <T = Job>(engineId: string, id: string) => camundaGet<T>(engineId, `/job/${encodeURIComponent(id)}`)
export const executeJob = <T = void>(engineId: string, id: string) => camundaPost<T>(engineId, `/job/${encodeURIComponent(id)}/execute`)
export const setJobRetries = <T = void>(engineId: string, id: string, body: any) => camundaPut<T>(engineId, `/job/${encodeURIComponent(id)}/retries`, body)
export const setJobSuspensionState = <T = void>(engineId: string, id: string, body: any) => camundaPut<T>(engineId, `/job/${encodeURIComponent(id)}/suspended`, body)
export const setJobDuedate = <T = void>(engineId: string, id: string, body: any) => camundaPut<T>(engineId, `/job/${encodeURIComponent(id)}/duedate`, body)

// Job definition helpers
export const getJobDefinitions = <T = JobDefinition[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/job-definition', params)
export const setJobDefinitionRetries = <T = void>(engineId: string, id: string, body: any) => camundaPut<T>(engineId, `/job-definition/${encodeURIComponent(id)}/retries`, body)
export const setJobDefinitionSuspensionState = <T = void>(engineId: string, id: string, body: any) => camundaPut<T>(engineId, `/job-definition/${encodeURIComponent(id)}/suspended`, body)

// -----------------------------
// Extended history helpers
// -----------------------------
export const getHistoricTaskInstances = <T = HistoricTaskInstance[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/history/task', params)
export const getHistoricVariableInstances = <T = HistoricVariableInstance[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/history/variable-instance', params)
export const getHistoricDecisionInstances = <T = HistoricDecisionInstance[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/history/decision-instance', params)

// Fetch a single historic decision instance by ID with optional inputs/outputs embedded.
// includeInputs and includeOutputs query params tell Camunda to embed those arrays in the response.
export async function getHistoricDecisionInstanceById<T = HistoricDecisionInstance>(
  engineId: string,
  id: string,
  options?: { includeInputs?: boolean; includeOutputs?: boolean }
): Promise<T> {
  const params: Record<string, boolean> = {}
  if (options?.includeInputs) params.includeInputs = true
  if (options?.includeOutputs) params.includeOutputs = true
  return await camundaGet<T>(engineId, `/history/decision-instance/${encodeURIComponent(id)}`, params)
}

// Helper to extract inputs from a decision instance fetched with includeInputs=true.
export async function getHistoricDecisionInstanceInputs<T = unknown>(engineId: string, id: string): Promise<T> {
  const instance = await getHistoricDecisionInstanceById<any>(engineId, id, { includeInputs: true })
  return (instance?.inputs ?? []) as T
}

// Helper to extract outputs from a decision instance fetched with includeOutputs=true.
export async function getHistoricDecisionInstanceOutputs<T = unknown>(engineId: string, id: string): Promise<T> {
  const instance = await getHistoricDecisionInstanceById<any>(engineId, id, { includeOutputs: true })
  return (instance?.outputs ?? []) as T
}
export const getUserOperationLog = <T = UserOperationLogEntry[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/history/user-operation', params)

// -----------------------------
// Metrics helpers
// -----------------------------
export const getMetrics = <T = Metric[]>(engineId: string, params?: Record<string, any>) => camundaGet<T>(engineId, '/metrics', params)
export const getMetricByName = <T = MetricResult>(engineId: string, name: string, params?: Record<string, any>) => camundaGet<T>(engineId, `/metrics/${encodeURIComponent(name)}`, params)

// -----------------------------
// Modification & Restart helpers
// -----------------------------
export const postProcessInstanceModification = <T = void>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/process-instance/${encodeURIComponent(id)}/modification`, body)
export const postProcessDefinitionModificationAsync = <T = Batch>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/process-definition/${encodeURIComponent(id)}/modification/executeAsync`, body)
export const postProcessDefinitionRestartAsync = <T = Batch>(engineId: string, id: string, body: any) => camundaPost<T>(engineId, `/process-definition/${encodeURIComponent(id)}/restart/executeAsync`, body)
