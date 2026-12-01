// The page as Markdown, for the Copy button. Each panel that has something to say carries a `md` function (set in
// main.js); the page is those, in the order they stand on screen, under a heading for the view.

/** A cell's text: DOM nodes by their text, pipes escaped, one line. Nothing is a dash; an empty string stays empty. */
export const cell = (v) => (v == null ? '—' : String(v.nodeType ? v.textContent : v).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'));

const NUMERIC = /^(?:—|[−+-]?[$#]?[\d.,]+(?:[%×]|\s?(?:pp|pts|min|s|days?))?(?:\s.*)?|[▲▼] \d+)$/;

/** A Markdown table. Columns empty in every row are left out; a column of figures is right-aligned. */
export function table(columns, rows) {
  if (!rows?.length) return null;
  const text = rows.map((r) => r.map(cell));
  const keep = columns.map((_, i) => i === 0 || text.some((r) => r[i] && r[i] !== '—'));
  const cols = columns.map(cell).filter((_, i) => keep[i]), body = text.map((r) => r.filter((_, i) => keep[i]));
  const right = cols.map((_, i) => i > 0 && body.every((r) => !r[i] || NUMERIC.test(r[i])));
  return [`| ${cols.join(' | ')} |`, `|${right.map((r) => (r ? ' ---: ' : ' --- ')).join('|')}|`, ...body.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

/** What an info button holds (its facts and sentences) as Markdown lines. */
export function about(btn) {
  const out = [];
  for (const kid of btn?.mdKids || []) {
    if (!kid?.nodeType) continue;
    if (kid.classList?.contains('pop-row')) out.push(`- **${cell(kid.querySelector('.pop-k'))}:** ${cell(kid.querySelector('.pop-v'))}`);
    else { const t = kid.textContent.replace(/\s+/g, ' ').trim(); if (t) out.push(`- ${t}`); }
  }
  return out.length ? out.join('\n') : null;
}

/** An empty panel's badge and words. */
export const emptyLine = (e) => `_${[e.badge, e.text].filter(Boolean).join(': ')}_`;

/** Joins blocks with a blank line between them, leaving out the empty ones. */
export const blocks = (...parts) => parts.flat(Infinity).filter((p) => p != null && p !== false && p !== '').join('\n\n');

/** Every panel under `root` that knows its Markdown, in page order. */
export function pageMarkdown(root, title, lines) {
  const parts = [...root.querySelectorAll('*')].filter((el) => typeof el.md === 'function').map((el) => { try { return el.md(); } catch (e) { return `_Could not copy this panel: ${e.message}_`; } });
  return `${blocks(`# ${title}`, lines.filter(Boolean).join('  \n'), parts)}\n`;
}

/** Puts text on the clipboard, with the old way as a fallback where the new one is refused. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not allowed here: try the old way */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
