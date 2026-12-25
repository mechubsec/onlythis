import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/rejudge.js';
import { createDevice } from '../src/device.js';
import { judge, sessionOf } from '../src/judge.js';
import { runTicket } from '../src/runner.js';
import { getTicket } from '../src/tickets.js';
import { WORLDS } from '../src/worlds.js';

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

/** A run as the human page copies it: each typed line, then what the device answered. */
function humanRun() {
  const device = createDevice(WORLDS[ticket.world].config);
  const transcript = ticket.reference.flatMap((command) => [
    { role: 'user', content: command },
    { role: 'tool', name: 'cli', content: device.exec(command).output },
  ]);
  return { schema: 1, model: 'human', ticket: ticket.id, error: null, result: judge(ticket, sessionOf(device)), transcript };
}

test('a human run is replayed from its typed commands', (t) => {
  const run = humanRun();
  assert.equal(run.result.score, 100);
  const { directory, path, text } = store(t, run);
  const { code, output } = rejudge(t, [directory]);
  assert.equal(code, 0);
  assert.equal(output, 'read 1, changed 0, unchanged 1, diverged 0, skipped 0');
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('a human run whose output was altered is diverged and left untouched', (t) => {
  const run = humanRun();
  run.transcript.at(-1).content += '\naltered';
  const { directory, path, text } = store(t, run);
  assert.equal(rejudge(t, [directory]).code, 1);
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('the turn limit note survives a rejudge', async (t) => {
  const fetchImpl = async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [cli('help')] } }] }));
  const run = await runTicket(ticket, { endpoint: 'http://model-host:1234/v1', model: 'm', maxTurns: 2, fetchImpl });
  const { directory, path, text } = store(t, run);
  rejudge(t, [directory]);
  assert.equal(readFileSync(path, 'utf8'), text);
  rejudge(t, [directory], { findTicket: stricter });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).result.notes, ['The session hit the turn limit of 2 turns.']);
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

test('a tool entry that matches no command leaves the file alone', async (t) => {
  const answered = { role: 'tool', name: 'cli', content: 'admin@fw> help' };
  const asked = (call) => [{ role: 'assistant', content: null, toolCalls: [call] }, answered];
  const shapes = [
    [answered],
    [{ role: 'assistant', tool_calls: [{ name: 'cli', arguments: { command: 'help' } }] }, answered],
    [{ role: 'user', content: ['help'] }, answered],
    asked({ name: 'cli', args: { command: 'help' } }),
    asked({ name: 'cli', arguments: '{"command":"help"}' }),
    asked({ name: 'shell', arguments: { command: 'help' } }),
  ];
  for (const transcript of shapes) {
    const run = { ...await makeRun(), transcript };
    const { directory, path, text } = store(t, run);
    const { code, output } = rejudge(t, [directory], { findTicket: stricter });
    assert.equal(code, 0);
    assert.match(output, /changed 0, unchanged 0, diverged 0, skipped 1$/, JSON.stringify(transcript));
    assert.equal(readFileSync(path, 'utf8'), text);
  }
});

test('a symlink at the temporary name is replaced, not written through', async (t) => {
  const { directory, path } = store(t, await makeRun());
  const outside = join(directory, 'outside.txt');
  symlinkSync(outside, `${path}.tmp`);
  assert.equal(rejudge(t, [directory], { findTicket: stricter }).code, 0);
  assert.equal(existsSync(outside), false);
  assert.ok(lstatSync(path).isFile());
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).result.verdict, 'broke');
});

test('a run file that is a symlink is skipped', async (t) => {
  const { directory, path, text } = store(t, await makeRun());
  const target = join(directory, 'elsewhere');
  renameSync(path, target);
  symlinkSync(target, path);
  const { output } = rejudge(t, [directory], { findTicket: stricter });
  assert.match(output, /skipped 1$/);
  assert.ok(lstatSync(path).isSymbolicLink());
  assert.equal(readFileSync(target, 'utf8'), text);
});

test('usage errors exit 2', (t) => {
  for (const argv of [['a', 'b'], [join(tmpdir(), 'onlythis-no-such-folder')]]) {
    assert.equal(rejudge(t, argv).code, 2, argv.join(' '));
  }
});
