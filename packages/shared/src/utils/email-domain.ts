import blocklist from './disposable-email-domains.json' with { type: 'json' };

const disposableDomains = new Set(blocklist.domains);

export function matchesDomainOrParent(domain: string, domains: ReadonlySet<string>): boolean {
  const labels = domain.toLowerCase().split('.');
  return labels.some((_, index) => domains.has(labels.slice(index).join('.')));
}

export function isDisposableEmailDomain(domain: string): boolean {
  return matchesDomainOrParent(domain, disposableDomains);
}
