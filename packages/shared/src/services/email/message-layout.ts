import escapeHtml from 'escape-html';

export interface MessageContent {
  brand?: string;
  edition?: string;
  markUrl?: string;
  heading?: string;
  subject: string;
  detail: string;
  facts?: ReadonlyArray<[string, string]>;
  actions: ReadonlyArray<{ label: string; url: string }>;
  note?: string;
}

/** One semantic model drives the HTML, inbox preview and text alternative. */
export function renderMessage({ subject, detail, facts = [], actions, note, heading,
  brand = 'EnterpriseGlue', edition, markUrl }: MessageContent) {
  const title = subject.replace(/[\r\n]+/g, ' ').trim();
  const suffix = edition ? ' ' + edition : '';
  const mark = markUrl && new URL(markUrl).protocol === 'https:'
    ? '<img alt="" width="34" height="16" style="vertical-align:middle;margin-right:8px" src="' +
      escapeHtml(markUrl) + '">'
    : '';
  const text = [
    brand + suffix, heading || title, detail,
    ...facts.map(([label, value]) => label + '\n' + value),
    ...actions.map(({ label, url }) => label + '\n' + url),
    note,
  ].filter(Boolean).join('\n\n');
  const buttons = actions.map(({ label, url }, index) => {
    if (!['https:', 'http:'].includes(new URL(url).protocol)) throw new Error('Invalid Cloud email destination');
    const colors = index === 0 ? 'background:#0f62fe;color:#ffffff' : 'background:#ffffff;color:#0043ce';
    return `<a href="${escapeHtml(url)}" style="display:inline-block;overflow-wrap:anywhere;word-break:break-word;box-sizing:border-box;max-width:100%;margin:8px 0 0;padding:12px 20px;font-size:16px;line-height:24px;border:1px solid #0f62fe;text-decoration:none;${colors}">${escapeHtml(label)}</a>`;
  }).join(' ');
  const details = facts.map(([label, value]) =>
    `<p style="margin:0 0 12px;white-space:pre-line"><strong style="display:block;color:#525252;font-size:14px">${escapeHtml(label)}</strong>${escapeHtml(value)}</p>`
  ).join('');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title>
<style>@media (prefers-color-scheme:dark){body{background:#121212!important}.mail{background:#262626!important;color:#fff!important}.mail strong,.note{color:#e0e0e0!important}}</style></head>
<body style="margin:0;background:#f4f4f4;color:#161616;font-family:'IBM Plex Sans',Arial,sans-serif">
<table class="mail" role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;table-layout:fixed">
<tr><td style="padding:14px 20px;overflow-wrap:anywhere;word-break:break-word;background:#000000;color:#ffffff;font-size:14px;line-height:20px">${mark}<strong>${escapeHtml(brand)}</strong>${escapeHtml(suffix)}</td></tr>
<tr><td style="padding:32px 24px;font-size:16px;line-height:24px;word-wrap:break-word;word-break:break-word;overflow-wrap:anywhere">
<h1 style="margin:0 0 16px;font-size:26px;font-weight:500;line-height:34px">${escapeHtml(heading || title)}</h1>
<p style="margin:0 0 16px">${escapeHtml(detail)}</p>
${details}<div>${buttons}</div>
${note ? `<p class="note" style="border-top:1px solid #e0e0e0;margin:24px 0 0;padding-top:16px;font-size:14px;line-height:20px;color:#525252">${escapeHtml(note)}</p>` : ''}
</td></tr></table></body></html>`;
  return { subject: title, html, text };
}
