import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountPanels } from '@src/enterprise/accountPanels';
import { sampleEntry } from '../../../test/fixtures/account-entry';
import { accountEntry, installAccountEntry, validateAccountEntry } from '@src/enterprise/accountEntry';
import { loadTrustedSystemFrontendModules } from '@src/enterprise/trustedSystemFrontendModules';
import { isOrganizationReviewPath, safeOrganizationDestination } from '@src/features/organizations/organizationPaths';
import { getDocumentationRequest } from '@src/utils/documentationAccess';

vi.mock('@src/enterprise/loadEnterpriseFrontendPlugin', () => ({
  createFrontendPluginContext: () => ({}), registerFrontendPlugin: vi.fn(),
}));

const ownerId = 'test.example';
const descriptor = {ownerId, entryPath:'/module.js',required:true,integrity:`sha256-${'a'.repeat(43)}=` as const};
const moduleFor = (id: string) => ({ownerId:id, accountEntry:sampleEntry, activate:()=>({})});
const request = '?request=00000000-0000-4000-8000-000000000001';
afterEach(()=>installAccountEntry(undefined));
describe('trusted account entry',()=>{
  it('accepts only named panels from the required account owner and clears them for standalone use', async () => {
    const session = () => null;
    const activate = () => ({routes: [], accountPanels: { session }});
    await loadTrustedSystemFrontendModules([descriptor], async () => ({...moduleFor(ownerId), activate}));
    expect(accountPanels()?.session).toBe(session);
    await loadTrustedSystemFrontendModules([]);
    expect(accountPanels()).toBeUndefined();
    await expect(loadTrustedSystemFrontendModules([descriptor], async () => ({ownerId, activate}))).rejects.toThrow('Required system');
    await expect(loadTrustedSystemFrontendModules([descriptor], async () => ({...moduleFor(ownerId),
      activate: () => ({routes: [], accountPanels:{login:session}})}))).rejects.toThrow('Required system');
    expect(accountPanels()).toBeUndefined();
  });
  it('does not recognize managed destinations or guide hints on standalone installations',async()=>{
    await loadTrustedSystemFrontendModules([]);
    expect(accountEntry()).toBeUndefined();
    expect(safeOrganizationDestination(sampleEntry.requestPath+request)).toBeUndefined();
    expect(getDocumentationRequest('?state='+'s'.repeat(43)+'&challenge='+'c'.repeat(43)+'&guide=first-project')?.guide).toBeUndefined();
    expect(safeOrganizationDestination('/t/example/login')).toBe('/t/example/login');
  });
  it('requires a single trusted owner and fails closed on a missing or optional module',async()=>{
    const result = await loadTrustedSystemFrontendModules([{...descriptor,required:false}],async()=>moduleFor(ownerId));
    expect(result.failures).toHaveLength(1);
    expect(accountEntry()).toBeUndefined();
    await expect(loadTrustedSystemFrontendModules([descriptor,{...descriptor,ownerId:'another.example'}],async d=>moduleFor(d.ownerId))).rejects.toThrow();
    expect(accountEntry()).toBeUndefined();
    await expect(loadTrustedSystemFrontendModules([descriptor],async()=>{throw Error('load failed')})).rejects.toThrow();
    expect(accountEntry()).toBeUndefined();
  });
  it('binds exact destinations and keeps operator decisions out of applicant routes',async()=>{
    await loadTrustedSystemFrontendModules([descriptor],async()=>moduleFor(ownerId));
    expect(accountEntry()?.intro).toBe(sampleEntry.intro);
    const path = sampleEntry.reviewPath+request+'&decision=approve';
    expect(isOrganizationReviewPath(path)).toBe(true);
    for(const invalid of [path+'&other=1',sampleEntry.requestPath+request+'&decision=approve',path+'#other','//other.test/'+path]) {
      expect(safeOrganizationDestination(invalid)).toBeUndefined();
    }
    for (const requestPath of ['/login/a','//other.test','/api/account','/a/b?x=1',sampleEntry.reviewPath]) {
      expect(()=>validateAccountEntry({...sampleEntry,requestPath})).toThrow();
    }
  });
});
