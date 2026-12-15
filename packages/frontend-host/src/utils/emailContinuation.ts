import { methodPresentation } from '../enterprise/accountPanels';
import { getDocumentationRequest, restoreDocumentationRequest } from './documentationAccess';
import { readOrganizationDestination, rememberOrganizationDestination } from '../features/organizations/organizationPaths';

const prefix = 'eg.email.continuation.';
const lifetime = 15 * 60_000;
const validKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function saveEmailContinuation(documentation: boolean) {
  try {
    const method = methodPresentation()?.pendingMethod?.();
    const request = documentation || method ? getDocumentationRequest('') : null;
    const profile = documentation && sessionStorage.getItem('enterpriseglue.documentation.account-view') === 'true';
    const destination = documentation ? undefined : readOrganizationDestination();
    if (!request && !profile && !destination && !method) return undefined;
    for (const key of Object.keys(localStorage).filter(key => key.startsWith(prefix))) {
      try {
        if (JSON.parse(localStorage.getItem(key) || '{}').expires > Date.now()) continue;
      } catch { /* Discard malformed navigation state. */ }
      localStorage.removeItem(key);
    }
    const key = crypto.randomUUID();
    localStorage.setItem(prefix + key, JSON.stringify({ request, destination, profile, method, expires: Date.now() + lifetime }));
    return key;
  } catch { return undefined; }
}

export function restoreEmailContinuation(key: string | null, documentation: boolean) {
  if (!key || !validKey.test(key)) return;
  try {
    const saved = JSON.parse(localStorage.getItem(prefix + key) || 'null');
    if (!saved || !Number.isFinite(saved.expires) || saved.expires <= Date.now() || saved.expires > Date.now() + lifetime) return;
    if (typeof saved.method === 'string') methodPresentation()?.restorePending?.(saved.method);
    if (documentation || typeof saved.method === 'string') {
      restoreDocumentationRequest(saved.request);
      if (saved.profile) sessionStorage.setItem('enterpriseglue.documentation.account-view', 'true');
    }
    if (!documentation && saved.destination) rememberOrganizationDestination(saved.destination);
    localStorage.removeItem(prefix + key);
  } catch { /* Authentication still works when browser storage is disabled. */ }
}
