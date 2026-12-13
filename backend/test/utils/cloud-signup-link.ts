import { expect } from 'vitest';

/** Verify the delivered action independently of the surrounding email copy. */
export function cloudSignupLink(text: string) {
  const links = text.split(/\r?\n/).filter(line => /^https?:\/\//.test(line));
  expect(links).toHaveLength(1);
  const url = new URL(links[0]!);
  expect(url.pathname).toBe('/api/auth/cloud-signup/email/verify');
  expect(url.searchParams.getAll('token')).toEqual([expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)]);
  return url;
}
