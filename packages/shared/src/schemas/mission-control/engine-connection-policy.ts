import { z } from 'zod';

// The settings entity loads this validator during database initialization.
// Keep it independent of engine contracts registered later by OpenAPI.
export const ENGINE_CONNECTION_MODES = ['direct', 'customer_sidecar'] as const;
export const ENGINE_AUTH_TYPES = ['none', 'basic', 'bearer', 'oauth2-client-credentials'] as const;

export const createEngineConnectionPolicySchema = () => z.object({
  connectionModes: z.array(z.enum(ENGINE_CONNECTION_MODES)).min(1).max(2)
    .refine(items => new Set(items).size === items.length, 'Choose each connection route only once'),
  authTypes: z.array(z.enum(ENGINE_AUTH_TYPES)).min(1).max(4)
    .refine(items => new Set(items).size === items.length, 'Choose each authentication method only once'),
}).strict().refine(policy => !policy.connectionModes.includes('direct') || policy.authTypes.some(type => type !== 'none'),
  'Direct connections require at least one authentication method with credentials')
  .describe('Allowed routes and endpoint authentication methods. All are included by default. No credentials requires an approved customer sidecar.');
export type EngineConnectionPolicy = z.infer<ReturnType<typeof createEngineConnectionPolicySchema>>;

export const ALL_ENGINE_CONNECTIONS: EngineConnectionPolicy = {
  connectionModes: ['direct', 'customer_sidecar'],
  authTypes: ['basic', 'bearer', 'oauth2-client-credentials', 'none'],
};
