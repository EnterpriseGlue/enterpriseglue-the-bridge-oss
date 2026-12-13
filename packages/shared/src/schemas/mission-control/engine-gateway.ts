import { z } from 'zod';

export const GatewayBaseUrlSchema = z.string().trim().max(2048).refine((value) => {
  if (!/^https?:\/\/[^/?#\\\s]+\/?$/i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !value.includes('@');
  } catch {
    return false;
  }
}, 'Enter an HTTP or HTTPS origin with an optional port.');

export const GatewayEnginePathSchema = z.string().trim().max(2048).refine((value) => {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  try {
    if (new URL(value, 'https://gateway.invalid').pathname !== value) return false;
    return value.split('/').every((segment) => {
      const decoded = decodeURIComponent(segment);
      return decoded !== '.' && decoded !== '..' && !/[\\/%?#;\x00-\x1f\x7f]/.test(decoded);
    });
  } catch {
    return false;
  }
}, 'Enter an engine path beginning with /.');

export function getGatewayEndpointDisplayPath(baseUrl: string | null, endpoint?: string | null): string | undefined {
  if (!baseUrl || !endpoint) return undefined;
  try {
    const url = new URL(endpoint);
    if (url.origin === new URL(baseUrl).origin && !url.username && !url.password) {
      return url.pathname + url.search + url.hash;
    }
  } catch {
    return undefined;
  }
}
