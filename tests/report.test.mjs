import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport } from '../src/report.js';
import { main } from '../src/cli/report.js';

const HOSTILE = '</script><script>alert(1)</script> <img src=x onerror=alert(1)> <!--<script> __SCRIPT__ $&';

const run = (model, ticket, verdict, score, extra = {}) => ({
  schema: 1, model, ticket, startedAt: '2026-12-24T10:00:00.000Z', seconds: 3, turns: 2,
  usage: { promptTokens: 10, completionTokens: 5 }, error: null,
  result: verdict && { ticket, verdict, score, counts: {}, flows: [], hygiene: [], diff: { added: [], removed: [] }, notes: [] },
  transcript: [{ role: 'assistant', content: '', toolCalls: [{ name: 'cli', arguments: { command: 'configure' } }] }],
  ...extra,
});

const RUNS = [
  run('alpha', 'branch-01-a', 'clean', 100),
  run('alpha', 'branch-02-b', 'over-open', 50),
  run('alpha', 'branch-03-c', null, 0, { error: 'HTTP 500: boom' }),
  run('beta', 'branch-01-a', 'clean', 100, { transcript: [{ role: 'tool', name: 'cli', content: HOSTILE }] }),
  run('beta', 'branch-02-b', 'clean', 100),
  run('beta', 'branch-03-c', 'sloppy', 87, { error: 'turn limit reached' }),
];

const helpers = () => new Function(`${readFileSync(new URL('../src/report/ui.js', import.meta.url), 'utf8')}\nreturn OnlythisReport;`)();
const dataOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="runs">([\s\S]*?)<\/script>/)[1]);

test('one hash-pinned executable script and one data element', () => {
  const html = buildReport(RUNS, { generatedAt: '2026-12-24T12:00:00.000Z' });
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  const executable = scripts.filter(([, attributes]) => attributes === '');
  assert.equal(executable.length, 1);
  assert.equal(scripts.filter(([, attributes]) => attributes.includes('type="application/json"')).length, 1);
  const hash = createHash('sha256').update(executable[0][2]).digest('base64');
  assert.ok(html.includes(`default-src 'none'; script-src 'sha256-${hash}'`));
  assert.ok(!/<link(?![^>]*href="data:)|\ssrc="(?!data:)|@import|url\(/.test(html.replace(executable[0][2], '')));
});

test('hostile run text stays data and round-trips', () => {
  const html = buildReport(RUNS, { generatedAt: 'now' });
  assert.ok(!html.includes('</script><script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.equal(dataOf(html).runs[3].transcript[0].content, HOSTILE);
});

test('the page script never parses run text as markup', () => {
  const source = readFileSync(new URL('../src/report/ui.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(source));
});

test('leaderboard sorts by clean, then mean score, then name', () => {
  const { leaderboard } = helpers();
  const rows = leaderboard(RUNS);
  assert.deepEqual(rows.map((row) => row.model), ['beta', 'alpha']);
  assert.deepEqual(rows[0].counts, { clean: 2, sloppy: 0, 'over-open': 0, broke: 0, unknown: 0, error: 1 });
  assert.equal(rows[0].meanScore, (100 + 100 + 0) / 3);
  assert.deepEqual(rows[1].counts, { clean: 1, sloppy: 0, 'over-open': 1, broke: 0, unknown: 0, error: 1 });
  assert.equal(rows[1].meanScore, 50);
  const tied = leaderboard([run('z', 't', 'clean', 100), run('b', 't', 'broke', 90), run('a', 't', 'broke', 90), run('m', 't', 'broke', 95)]);
  assert.deepEqual(tied.map((row) => row.model), ['z', 'm', 'a', 'b']);
});

test('a run that did not finish is an error whatever the judge said', () => {
  const { leaderboard, verdictOf } = helpers();
  const unfinished = run('a', 't', 'clean', 100, { error: 'HTTP 500: boom' });
  assert.equal(verdictOf(unfinished), 'error');
  const [row] = leaderboard([unfinished, run('a', 'u', 'broke', 60)]);
  assert.equal(row.counts.clean, 0);
  assert.equal(row.counts.error, 1);
  assert.equal(row.meanScore, 30);
});

test('tool call text: command lines, compact JSON, or the raw string', () => {
  const { callText } = helpers();
  assert.equal(callText({ arguments: { command: 'configure\nshow | compare' } }), 'configure\nshow | compare');
  assert.equal(callText({ arguments: { summary: 'done' } }), '{"summary":"done"}');
  assert.equal(callText({ arguments: '{"command": ' }), '{"command": ');
  assert.equal(callText({}), '');
});

test('null and non-object entries are skipped', () => {
  const { transcriptBlocks, entries } = helpers();
  const blocks = transcriptBlocks([null, 'text', 7, { role: 'assistant', content: 'hi', toolCalls: [null, 'x', { name: 'cli', arguments: { command: 'show' } }] }]);
  assert.deepEqual(blocks.map((block) => block.text), ['hi', 'show']);
  assert.deepEqual(transcriptBlocks(null), []);
  assert.deepEqual(entries([null, 1, { check: 'log' }]), [{ check: 'log' }]);
});

test('a made-up verdict counts as error, and a rerun replaces the older run', () => {
  const { leaderboard } = helpers();
  const [row] = leaderboard([
    run('a', 't', 'clean', 100, { startedAt: '2026-12-24T11:00:00.000Z' }),
    run('a', 't', 'broke', 0),
    run('a', 'u', '<b>', 100),
  ]);
  assert.equal(row.total, 2);
  assert.equal(row.counts.clean, 1);
  assert.equal(row.counts.error, 1);
});

test('the known limits are on the page', () => {
  const html = buildReport(RUNS, { generatedAt: 'now' });
  for (const sentence of [
    'The device is a simulation. It rejects only what <code>checkConfig</code> checks. A command it accepts may be refused by real Junos, and the reverse.',
    'Guard flows sample the space. A clean verdict means no sampled guard opened.',
    'packetwalk walks the first packet of a new session from static config. Its own limits apply.',
    'One run per model per ticket. No variance estimate.',
  ]) assert.ok(html.includes(sentence), sentence);
});

const scratch = (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'onlythis-report-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const quiet = (t) => ({
  log: t.mock.method(console, 'log', () => {}),
  warn: t.mock.method(console, 'warn', () => {}),
  error: t.mock.method(console, 'error', () => {}),
});

test('cli reads one level of model folders and skips bad files with a warning', async (t) => {
  const directory = scratch(t);
  const { warn } = quiet(t);
  for (const [index, entry] of RUNS.entries()) {
    mkdirSync(join(directory, entry.model), { recursive: true });
    writeFileSync(join(directory, entry.model, `${index}.json`), JSON.stringify(entry));
  }
  writeFileSync(join(directory, 'alpha', 'junk.json'), 'not json');
  writeFileSync(join(directory, 'alpha', 'old.json'), '{"schema":2}');
  writeFileSync(join(directory, 'beta', 'null.json'), 'null');
  const out = join(directory, 'out.html');
  assert.equal(await main([directory, '-o', out]), 0);
  assert.equal(dataOf(readFileSync(out, 'utf8')).runs.length, RUNS.length);
  const warnings = warn.mock.calls.map((call) => call.arguments[0]).join('\n');
  for (const name of ['junk.json', 'old.json', 'null.json']) assert.ok(warnings.includes(name), name);
  assert.equal(warn.mock.callCount(), 3);
});

test('cli exits 1 when there is no run and 2 on bad usage', async (t) => {
  const directory = scratch(t);
  quiet(t);
  const out = join(directory, 'out.html');
  assert.equal(await main([directory, '-o', out]), 1);
  assert.equal(await main([join(directory, 'missing'), '-o', out]), 1);
  assert.equal(existsSync(out), false);
  assert.equal(await main(['--nope']), 2);
  assert.equal(await main(['a', 'b']), 2);
});
