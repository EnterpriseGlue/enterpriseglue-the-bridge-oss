const storageKey = 'enterpriseglue.documentation.browser-request';
const lifetime = 15 * 60 * 1000;
// Display hints only. The gateway holds the destination and verifier.
const guideTitles = new Map([
  ['first-project', 'Start your first project'],
  ['overview', 'EnterpriseGlue overview'],
  ['account', 'Account access'],
  ['reference', 'Reference'],
  ['tutorials', 'Tutorials'],
  ['concepts', 'Concepts'],
]);
type DocumentationRequest = { state: string; challenge: string; createdAt: number; guide?: string };
export function documentationTitle(request: DocumentationRequest | null) {
  return guideTitles.get(request?.guide ?? '');
}
const valid = (value: unknown): value is DocumentationRequest => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as DocumentationRequest;
  return /^[A-Za-z0-9_-]{43}$/.test(candidate.state) && /^[A-Za-z0-9_-]{43}$/.test(candidate.challenge)
    && Number.isFinite(candidate.createdAt) && candidate.createdAt <= Date.now() && candidate.createdAt > Date.now() - lifetime;
};
export function getDocumentationRequest(search: string): DocumentationRequest | null {
  try {
    const query = new URLSearchParams(search);
    if (query.has('state') || query.has('challenge')) {
      const hint = query.get('guide') ?? '';
      const next = { ...(guideTitles.has(hint) ? { guide: hint } : {}), state: query.get('state'), challenge: query.get('challenge'), createdAt: Date.now() };
      if (!valid(next)) return null;
      sessionStorage.setItem(storageKey, JSON.stringify(next));
      return next;
    }
    const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    return valid(saved) ? saved : null;
  } catch { return null; }
}
// The gateway retains the PKCE verifier in its own HttpOnly cookie. This copy
// contains only the public challenge and navigation state for a new mail tab.
export function restoreDocumentationRequest(value: unknown) {
  if (valid(value)) sessionStorage.setItem(storageKey, JSON.stringify(value));
}

export function clearDocumentationRequest(): void {
  try { sessionStorage.removeItem(storageKey); } catch { /* No authority is stored in browser storage. */ }
}
export function isDocumentationIntent(search: string): boolean {
  return new URLSearchParams(search).get('intent') === 'documentation';
}
export function accountDestination(documentation: boolean): string {
  return documentation ? '/documentation/access' : '/login';
}

export function configuredDocumentationOrigin(value: string): string {
  const origin = new URL(value);
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('Invalid documentation origin');
  }
  return origin.origin;
}

export function documentationAccountLink(origin: string): string {
  return new URL('/?account=1', origin).href;
}
