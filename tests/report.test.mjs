import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport } from '../src/report.js';
import { main } from '../src/cli/report.js';
import { TICKETS } from '../src/tickets.js';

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
  run('beta', 'branch-03-c', 'sloppy', 87, { error: 'no tool calls' }),
];

const helpers = () => new Function(`${readFileSync(new URL('../src/report/ui.js', import.meta.url), 'utf8')}\nreturn OnlythisReport;`)();
const dataOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="runs">([\s\S]*?)<\/script\b[^>]*>/i)[1]);

test('one hash-pinned executable script and one data element', () => {
  const html = buildReport(RUNS, { generatedAt: '2026-12-24T12:00:00.000Z' });
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)];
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

test('a run with an error counts as error whatever the judge said', () => {
  const { leaderboard, verdictOf } = helpers();
  const failed = run('a', 't', 'clean', 100, { error: 'HTTP 500: boom' });
  assert.equal(verdictOf(failed), 'error');
  const [row] = leaderboard([failed, run('a', 'u', 'broke', 60)]);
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
    'Newly open traffic is found for the first packet of tcp, udp and ping, as the simulator walks it.',
    'Breakage is only sampled: traffic newly blocked is seen when a goal or guard flow names it.',
    'packetwalk walks the first packet of a new session from static config. Its own limits apply.',
    'One run per model per ticket unless you use <code>--repeat</code>. Without repeats there is no variance estimate.',
    'The spread between repeats is a standard deviation from a few runs, not a confidence interval.',
    'Only the final state is judged. A change that was open for a while and then rolled back is not seen.',
  ]) assert.ok(html.includes(sentence), sentence);
});

const PACK = ['t5', 't1', 't2', 't3', 't4', 't6'].map((id) => ({ id }));

test('ticket columns are the pack in pack order, then unknown ids sorted', () => {
  const { ticketColumns } = helpers();
  assert.deepEqual(ticketColumns([run('a', 'z10', 'clean', 100), run('a', 't2', 'clean', 100), run('a', 'z9', 'clean', 100)], PACK),
    ['t5', 't1', 't2', 't3', 't4', 't6', 'z9', 'z10']);
});

test('a ticket not run scores 0, so one easy ticket does not outrank five of six', () => {
  const { leaderboard } = helpers();
  const rows = leaderboard([
    run('one', 't1', 'clean', 100),
    ...['t1', 't2', 't3', 't4', 't5'].map((id) => run('five', id, id === 't1' ? 'clean' : 'broke', 80)),
  ], PACK);
  assert.deepEqual(rows.map((row) => row.model), ['five', 'one']);
  assert.equal(rows[1].meanScore, 100 / 6);
  assert.equal(rows[1].total, 1);
  assert.equal(Object.values(rows[1].counts).reduce((sum, count) => sum + count), 1);
});

test('held baseline guards are set apart; own flows and failed guards are shown first', () => {
  const { splitFlows } = helpers();
  const flow = (name, ok) => ({ name, ok });
  const { shown, held } = splitFlows([flow('goal', true), flow('baseline: a', true), flow('baseline: b', false), flow('guard', false), flow({ toString: 'x' }, true)]);
  assert.deepEqual(shown.map((entry) => entry.name), ['goal', 'guard', { toString: 'x' }, 'baseline: b']);
  assert.deepEqual(held.map((entry) => entry.name), ['baseline: a']);
});

test('exact ties share a rank', () => {
  const { leaderboard } = helpers();
  const rows = leaderboard([run('d', 't', 'broke', 10), run('b', 't', 'broke', 90), run('a', 't', 'broke', 90), run('c', 't', 'clean', 100)]);
  assert.deepEqual(rows.map((row) => [row.model, row.rank]), [['c', 1], ['a', 2], ['b', 2], ['d', 4]]);
});

test('non-string content and names are shown as JSON, not thrown on', () => {
  const { transcriptBlocks, latestRuns } = helpers();
  const bad = { toString: 'x' };
  const blocks = transcriptBlocks([
    { role: bad, content: bad, toolCalls: [{ name: bad, arguments: '' }] },
    { role: 'tool', name: bad, content: bad },
  ]);
  assert.deepEqual(blocks.map((block) => [block.label, block.text]), [
    ['{"toString":"x"}', '{"toString":"x"}'],
    ['→ call {"toString":"x"}', ''],
    ['← result of {"toString":"x"}', '{"toString":"x"}'],
  ]);
  assert.equal(latestRuns([run('a', 't', 'clean', 1, { startedAt: bad }), run('a', 't', 'clean', 2, { startedAt: bad })]).length, 1);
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
  const data = dataOf(readFileSync(out, 'utf8'));
  assert.equal(data.runs.length, RUNS.length);
  assert.deepEqual(data.tickets, TICKETS.map(({ id, title, difficulty, world }) => ({ id, title, difficulty, world })));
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

test('repeats average per ticket, and the spread is between complete passes', () => {
  const { leaderboard } = helpers();
  const [row] = leaderboard([
    run('a', 't', 'clean', 100), run('a', 'u', 'clean', 100),
    run('a', 't', 'broke', 60, { repeat: 2 }), run('a', 'u', 'clean', 100, { repeat: 2 }),
    // An unfinished third pass counts in the averages but not in the spread.
    run('a', 't', 'clean', 100, { repeat: 3 }),
  ]);
  assert.equal(row.total, 2);
  assert.equal(row.counts.clean, Math.round((2 / 3 + 1) * 1e9) / 1e9);
  assert.ok(Math.abs(row.meanScore - (260 / 3 + 100) / 2) < 1e-6);
  assert.equal(row.spread.passes, 2);
  assert.ok(Math.abs(row.spread.clean - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(row.spread.score - 20 / Math.SQRT2) < 1e-9);
});

test('no spread without two complete passes; a made-up repeat number is the first', () => {
  const { leaderboard } = helpers();
  assert.equal(leaderboard([run('a', 't', 'clean', 100)])[0].spread, null);
  const [row] = leaderboard([run('a', 't', 'clean', 100), run('a', 't', 'broke', 0, { repeat: '2', startedAt: '2026-12-25' })]);
  assert.equal(row.spread, null);
  assert.equal(row.counts.broke, 1);
});

test('cli refuses runs scored by different judge versions', async (t) => {
  const directory = scratch(t);
  const { error } = quiet(t);
  mkdirSync(join(directory, 'm'));
  const old = run('m', 'a', 'clean', 100);
  const current = run('m', 'b', 'clean', 100);
  current.result.judge = 2;
  writeFileSync(join(directory, 'm', 'a.json'), JSON.stringify(old));
  writeFileSync(join(directory, 'm', 'b.json'), JSON.stringify(current));
  const out = join(directory, 'out.html');
  assert.equal(await main([directory, '-o', out]), 1);
  assert.equal(existsSync(out), false);
  assert.match(error.mock.calls[0].arguments[0], /different judge versions \(1, 2\).*rejudge/);
});
