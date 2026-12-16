import { z } from 'zod';

export const CloudMicrosoftEmailRequestSchema = z.object({ email: z.email().max(320) }).strict();
export const CloudMicrosoftEmailDestinationSchema = z.enum(['/cloud/onboarding', '/login', '/documentation/access']);
export const CloudMicrosoftEmailCompleteSchema = z.object({ destination: CloudMicrosoftEmailDestinationSchema }).strict();

// Optional sign-in choices are presentation only and carry no identity authority.
export const CloudMicrosoftEmailConflictSchema = z.strictObject({
  error: z.string(),
  providerId: z.string().min(1).max(160),
  email: z.boolean(),
  passkey: z.boolean(),
});
