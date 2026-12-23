import { z } from 'zod';

// Paths use individual field names and decimal array indices, so a period
// or slash in a map key cannot change which field receives a type.
// Fixed codes only. No stream fragments, exception messages or remote class names.
const omissionReason = z.enum(['cycle', 'custom', 'map-key', 'comparator', 'layout']);
export type JavaOmissionReason = z.infer<typeof omissionReason>;

export const JavaPreviewSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('available'),
    utcProjection: z.literal(true).optional(),
    omitted: z.array(z.object({ path: z.array(z.string()), reason: omissionReason })).optional(),
    className: z.string().optional(),
    fields: z.array(z.object({ path: z.array(z.string()), type: z.string() })),
  }),
  z.object({
    status: z.literal('unavailable'),
    diagnostic: omissionReason.optional(),
    reason: z.enum(['unsupported', 'invalid', 'limit']),
  }),
]);
export type JavaPreview = z.infer<typeof JavaPreviewSchema>;

// A reference is only a selection hint. The original read route always
// reauthorizes the user and verifies the current serialized value.
export const BinaryPreviewSchema = z.object({
  status: z.enum(['metadata', 'deferred', 'limit', 'invalid', 'busy', 'timeout', 'unavailable', 'loaded']),
  kind: z.enum(['Java', 'PDF', 'PNG', 'JPEG', 'GIF', 'WebP', 'File', 'Bytes', 'Binary']),
  sizeBytes: z.number().int().nonnegative().optional(),
  ref: z.string().regex(/^[a-p]{64}$/).optional(),
});
export type BinaryPreview = z.infer<typeof BinaryPreviewSchema>;
