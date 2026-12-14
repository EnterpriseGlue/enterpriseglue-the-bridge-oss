import { z } from 'zod';

// A deployment supplies plain text. The sender retains control of recipients,
// origin, link lifetimes, actions, interpolation and HTML escaping.
const line = z.string().trim().min(1).max(500).regex(/^[^\r\n<>]+$/);
const route = z.string().max(128).regex(/^\/[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/);
const message = z.strictObject({ subject: line, detail: line, action: line });
export const accountMessagesSchema = z.strictObject({
  version: z.literal(1), edition: line.max(50), reviewPath: route, requestPath: route,
  signIn: line, read: line, readSubject: line, confirm: line.refine(text => text.includes('{minutes}')),
  existing: message, review_requested: message.extend({ secondary: line }), received: message,
  approved: message, rejected: message, ready: message, joined: message, declined: message,
}).refine(value => value.requestPath !== value.reviewPath, 'Review and request routes must be distinct');

export function fillMessage(template: z.infer<typeof message>, values: {name: string; email: string}) {
  const format = (text: string) => text.replace(/\{(name|email)\}/g, (_, key: 'name' | 'email') => values[key]);
  return {subject: format(template.subject), detail: format(template.detail), action: format(template.action)};
}
