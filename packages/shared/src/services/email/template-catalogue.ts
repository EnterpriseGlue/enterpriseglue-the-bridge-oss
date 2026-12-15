import { createHash } from 'node:crypto';
import { renderMessage } from './message-layout.js';

export type TemplateBody = { subject: string; htmlTemplate: string; textTemplate: string | null };
type Template = TemplateBody & { name: string; variables: string };
type Values = Record<string, string>;

function template(name: string, subject: string, detail: string, action: string, link: string, note: string): Template {
  // Build editable source using the same markup as delivery. No placeholders
  // are accepted by the URL validator for messages going to a recipient.
  const slot = 'https://example.invalid/action';
  const mail = renderMessage({
    brand: '{{platformName}}', subject, detail, note,
    actions: [{label: action, url: slot}],
  });
  const htmlTemplate = mail.html.replace(slot, '{{' + link + '}}');
  const textTemplate = mail.text.replace(slot, '{{' + link + '}}');
  const variables = JSON.stringify([...new Set([...htmlTemplate.matchAll(/{{(\w+)}}/g)].map(m => m[1]))]);
  return { name, subject, htmlTemplate, textTemplate, variables };
}

export const defaultTemplates: Record<string, Template> = {
  invite: template('User Invitation', "You've been invited to {{platformName}}",
    '{{invitationDetail}} {{verificationInstructions}}', 'Accept invitation', 'inviteLink',
    'This invitation expires in {{expiresIn}}.'),
  password_reset: template('Password Reset', 'Reset your {{platformName}} password',
    'Use this link within {{expiresIn}} to choose a new password.', 'Reset password', 'resetLink',
    'If you didn’t request a reset, ignore this email. Your password won’t change.'),
  welcome: template('Welcome Email', 'Welcome to {{platformName}}',
    '{{greeting}} sign in with {{email}}. Choose a new password when prompted.', 'Sign in', 'loginLink',
    'If you weren’t expecting this account, contact your administrator.'),
  email_verification: template('Email Verification', 'Verify your email for {{platformName}}',
    '{{greeting}} confirm your email address within {{expiresIn}} to finish setting up your account.',
    'Verify email address', 'verifyLink', 'If you didn’t create this account, you can ignore this email.'),
};
defaultTemplates.verification = defaultTemplates.email_verification!;

// Exact original subject, HTML and text fingerprints of the v0.45 TypeORM
// seeds, admin resets and adapter seeds. No matching by ID or by name alone.
const previousDefaults: Record<string, string[]> = {
  'invite': [
    'dccc6446764c45d8dab5a30e71ec9248249692d233efb6fdb923024a24c751b1',
    'c4737f970ce471c05b9b6f9f06881f3e4645a02852c8130510d8ef4911dcbced',
    'c6181f6ac582a126003cf73cb2f9691ceafaa32d48b0b169db26ba7f9530a374'
  ],
  'password_reset': [
    'ccf9405c74b669c10b92db1c3d7c9b524aa1f34caa472a307ab4d1f275de0520',
    '3077f6e79cde44357427383e6038d7dece91a4573be12a9a79e2dbd88879220c',
    '607a159414632b59b8b025f73f6b56fa587eab37c2673c2a69efe99d33c0c3fa'
  ],
  'welcome': [
    'bebd79129786f6e29bc05f419eff7a331cbd6be45764d6031d48b0dcece5b80c',
    '8203e426f94698543fb9c7ac608e07f4f81fc1453383542afb82552ef680ab15'
  ],
  'email_verification': [
    'ac7f57f0447eea1418faffeb116abe7a9f1f9868c860c4207a6e4f8e8fed846a',
    '3bb4e33e66455b40e669f40d4a237ae90e0341e09fbfa7c842314140520ba4e6'
  ],
  'verification': [
    '8b61496805e39f4b6e76b39e391a296b7149bad87d96419c720b5b5aa10174b2'
  ]
};

export function isBuiltIn(type: string, template: TemplateBody) {
  const baseline = defaultTemplates[type];
  if (!baseline) return false;
  const {subject, htmlTemplate, textTemplate} = template;
  if (subject === baseline.subject && htmlTemplate === baseline.htmlTemplate && textTemplate === baseline.textTemplate) return true;
  const digest = createHash('sha256').update(JSON.stringify([subject, htmlTemplate, textTemplate])).digest('hex');
  return previousDefaults[type]?.includes(digest) ?? false;
}

export function linkAliases(values: Values): Values {
  const result = {...values};
  for (const names of [['inviteLink','inviteUrl'], ['resetLink','resetUrl'], ['loginLink','loginUrl'],
    ['verifyLink','verificationUrl','verifyUrl','verificationLink']]) {
    const value = names.map(name => values[name]).find(Boolean);
    if (value) for (const name of names) result[name] = value;
  }
  return result;
}

export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Resolve once. Dollar signs, braces and ampersands in user input are data.
export function interpolate(source: string, values: Values, html = false, strict = false) {
  const slot = /{{\s*([^{}]+?)\s*}}/g;
  if (strict && (source.includes('{{{') || source.replace(slot, '').includes('{{'))) throw new Error('Malformed email field');
  return source.replace(slot, (original, key: string) => {
    const value = Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;
    if (typeof value !== 'string' || (strict && !value.trim())) {
      if (strict) throw new Error('Unresolved email field');
      return original;
    }
    return html ? escapeHtml(value) : value;
  });
}

export function renderOverride(template: TemplateBody, values: Values, fallback: ReturnType<typeof renderMessage>) {
  const fields = linkAliases(values);
  const links = ['inviteLink', 'loginLink', 'resetLink', 'verifyLink'].map(k => fields[k]).filter(Boolean) as string[];
  try {
    const subject = interpolate(template.subject, fields, false, true).replace(/[\r\n]+/g, ' ').trim();
    const html = interpolate(template.htmlTemplate, fields, true, true);
    const text = template.textTemplate ? interpolate(template.textTemplate, fields, false, true) : fallback.text;
    const targets = Array.from(html.matchAll(/<a\b[^>]*?\shref\s*=\s*(["'])(.*?)\1/gi), match => match[2]);
    if (!subject || !html.trim() || !text.trim() || links.some(url => subject.includes(url) ||
      !targets.includes(escapeHtml(url)) || !text.includes(url))) return fallback;
    return { subject, html, text };
  } catch {
    // A stale custom field must never leave the recipient without a working link.
    return fallback;
  }
}
