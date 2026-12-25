import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/rejudge.js';
import { runTicket } from '../src/runner.js';
import { getTicket } from '../src/tickets.js';

const ticket = getTicket('branch-01-guest-printer');

const call = (name, args) => ({ id: name, type: 'function', function: { name, arguments: args } });
const cli = (command) => call('cli', JSON.stringify({ command }));

/** A run made by the real runner: a long output, a call refused for sending object arguments, the reference answer. */
async function makeRun() {
  const turns = [
    [call('cli', { command: 'configure' }), cli('show configuration\n'.repeat(20))],
    [cli(`${ticket.reference.join('\n')}\nshow configuration | match http://model-host:1234/v1`)],
    [call('done', '{}')],
  ];
  let turn = 0;
  const fetchImpl = async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: turns[turn++] } }] }));
  return runTicket(ticket, { endpoint: 'http://model-host:1234/v1', model: 'Org/m', fetchImpl });
}

/** Write one run file under a fresh DIR/<folder>/ and return the paths. */
function store(t, run) {
  const directory = mkdtempSync(join(tmpdir(), 'onlythis-rejudge-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'org-m'));
  const path = join(directory, 'org-m', `${ticket.id}.json`);
  const text = `${JSON.stringify(run, null, 2)}\n`;
  writeFileSync(path, text);
  return { directory, path, text };
}

/** Run the command with everything it prints captured. */
function rejudge(t, argv, seams) {
  const lines = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (line) => lines.push(line));
  const code = main(argv, seams);
  t.mock.restoreAll();
  return { code, output: lines.join('\n') };
}

/** The same ticket with one more goal that no run meets. */
const stricter = () => ({
  ...ticket,
  flows: [...ticket.flows, { name: 'new flow', role: 'goal', want: 'allow', sourceIp: '172.16.50.30', destIp: '10.10.10.30', protocol: 'tcp', destPort: 22 }],
});

test('a run made by runTicket is left as it was', async (t) => {
  const run = await makeRun();
  assert.equal(run.result.verdict, 'clean');
  const { directory, path, text } = store(t, run);
  const { code, output } = rejudge(t, [directory]);
  assert.equal(code, 0);
  assert.equal(output, 'read 1, changed 0, unchanged 1, diverged 0, skipped 0');
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('a ticket that gained a flow the run fails rewrites the result only', async (t) => {
  const run = await makeRun();
  const { directory, path } = store(t, run);
  const { code, output } = rejudge(t, [directory], { findTicket: stricter });
  assert.equal(code, 0);
  assert.match(output, new RegExp(`^Org/m ${ticket.id} clean 100 -> broke \\d+\\nread 1, changed 1, unchanged 0, diverged 0, skipped 0$`));
  const rewritten = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(rewritten.result.verdict, 'broke');
  assert.deepEqual({ ...rewritten, result: run.result }, run);
  assert.deepEqual(readdirSync(join(directory, 'org-m')), [`${ticket.id}.json`]);
});

test('altered tool output is reported as diverged and the file is not touched', async (t) => {
  const run = await makeRun();
  run.transcript.findLast((entry) => entry.name === 'cli').content += '\naltered';
  const { directory, path, text } = store(t, run);
  const { code, output } = rejudge(t, [directory], { findTicket: stricter });
  assert.equal(code, 1);
  assert.equal(output, `diverged: ${path}\nread 1, changed 0, unchanged 0, diverged 1, skipped 0`);
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('unknown tickets and unreadable files are skipped', async (t) => {
  const { directory } = store(t, { ...await makeRun(), ticket: 'gone-01' });
  writeFileSync(join(directory, 'org-m', 'broken.json'), '{');
  writeFileSync(join(directory, 'org-m', 'odd.json'), JSON.stringify({ schema: 1, model: 'm', ticket: ticket.id }));
  const { code, output } = rejudge(t, [directory]);
  assert.equal(code, 0);
  assert.match(output, /read 3, changed 0, unchanged 0, diverged 0, skipped 3$/);
});

test('usage errors exit 2', (t) => {
  for (const argv of [['a', 'b'], [join(tmpdir(), 'onlythis-no-such-folder')]]) {
    assert.equal(rejudge(t, argv).code, 2, argv.join(' '));
  }
});
