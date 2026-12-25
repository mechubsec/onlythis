// Node side of the report: one offline document with a hash-pinned Content-Security-Policy.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const dataUri = (path) => `data:image/svg+xml;base64,${Buffer.from(read(path)).toString('base64')}`;

/**
 * Build the report page.
 * @param {object[]} runs run objects as the runner returns them
 * @param {{generatedAt: string, tickets?: {id: string, title: string, difficulty: number, world: string}[]}} options the ticket pack, in order
 * @returns {string} one self-contained HTML document
 */
export function buildReport(runs, { generatedAt, tickets = [] }) {
  const script = `\n${read('./report/ui.js')}`;
  if (/<\/script|<!--/i.test(script)) throw new Error('ui.js contains text that would end or confuse the script element');
  const hash = createHash('sha256').update(script).digest('base64');
  const parts = {
    __CSP__: `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`,
    __MARK_DARK__: dataUri('../mechub-mark.svg'),
    __MARK_LIGHT__: dataUri('../mechub-mark-light.svg'),
    __DATA__: JSON.stringify({ generatedAt, tickets, runs }).replaceAll('<', '\\u003c'),
    __SCRIPT__: script,
  };
  // One pass with a function: inserted run text is never rescanned for placeholders or $-patterns.
  return read('./report/page.html').replace(/__(?:CSP|MARK_DARK|MARK_LIGHT|DATA|SCRIPT)__/g, (name) => parts[name]);
}
