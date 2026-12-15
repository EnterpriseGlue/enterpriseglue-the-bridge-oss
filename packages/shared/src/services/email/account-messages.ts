import { z } from 'zod';

// Text only. A deployment may choose help paths within its configured documentation origin.
const line = z.string().trim().min(1).max(500).regex(/^[^\r\n<>]+$/);
const plain = line.regex(/^[^{}]+$/);
const route = z.string().max(128).regex(/^\/[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/);
const format = line.refine(text => !/[{}]/.test(text.replace(/\{(name|email)\}/g, '')));
const message = z.strictObject({ subject: format, detail: format, action: format });
const withGuide = message.extend({
  guide: z.strictObject({label: plain, path: z.union([z.literal('/'), route])}).optional(),
});
export const accountMessagesSchema = z.strictObject({
  version: z.literal(1), edition: plain.max(50), reviewPath: route, requestPath: route,
  signIn: plain, signInSubject: plain.optional(), read: plain, readSubject: plain,
  confirm: line.refine(text => text.includes('{minutes}') && !/[{}]/.test(text.replace(/\{minutes\}/g, ''))),
  existing: z.strictObject({subject:plain,detail:plain,action:plain}),
  review_requested: message.extend({ secondary: plain }), received: withGuide,
  approved: withGuide, rejected: withGuide, ready: withGuide, joined: message, declined: message,
}).refine(value => value.requestPath !== value.reviewPath, 'Review and request routes must be distinct');

export function fillMessage(template: z.infer<typeof message>, values: {name: string; email: string}) {
  const resolve = (text: string) => text.replace(/\{(name|email)\}/g, (_, key: 'name' | 'email') => values[key]);
  return {subject: resolve(template.subject), detail: resolve(template.detail), action: resolve(template.action)};
}
