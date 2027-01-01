import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRANCH_CONFIG } from '../src/worlds/branch.js';
import { getTicket } from '../src/tickets.js';
import { formatResult } from '../src/cli/play.js';

const BIN = fileURLToPath(new URL('../bin/onlythis.mjs', import.meta.url));
const cli = (args, input = '') => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', input });

const folder = mkdtempSync(join(tmpdir(), 'onlythis-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const fileWith = (name, text) => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};

test('list prints the tickets', () => {
  const { status, stdout } = cli(['list']);
  assert.equal(status, 0);
  assert.match(stdout, /branch-01-guest-printer/);
  assert.match(stdout, /branch-04-already-open/);
});

test('show prints the request and the base config', () => {
  const { status, stdout } = cli(['show', 'branch-01-guest-printer']);
  assert.equal(status, 0);
  assert.ok(stdout.includes(getTicket('branch-01-guest-printer').request));
  assert.match(stdout, /^set security /m);
});

test('selftest exits 0', () => {
  assert.equal(cli(['selftest']).status, 0);
});

test('judge exits 0 only when clean', () => {
  const base = fileWith('base.set', BRANCH_CONFIG.replaceAll('\n', '\r\n'));
  const clean = cli(['judge', 'branch-04-already-open', '--config', base]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /clean/);
  const broke = cli(['judge', 'branch-01-guest-printer', '--config', base]);
  assert.equal(broke.status, 1);
  assert.match(broke.stdout, /FAIL/);
});

test('judge refuses a config the device could not commit', () => {
  const policy = 'set security policies from-zone guest to-zone trust policy half';
  const bad = fileWith('bad.set', `${BRANCH_CONFIG}${policy} match source-address nowhere destination-address any application any\n${policy} then permit\n`);
  const { status, stdout, stderr } = cli(['judge', 'branch-04-already-open', '--config', bad]);
  assert.equal(status, 2);
  assert.match(stderr, /address 'nowhere' is not defined/);
  assert.equal(stdout, '');
});

test('usage errors exit 2', () => {
  const braces = fileWith('braces.conf', 'security {\n}\n');
  const form = cli(['judge', 'branch-04-already-open', '--config', braces]);
  assert.equal(form.status, 2);
  assert.match(form.stderr, /set form.*show configuration \| display set/s);
  assert.equal(cli(['judge', 'branch-04-already-open', '--config', join(folder, 'absent')]).status, 2);
  assert.equal(cli(['judge', 'branch-04-already-open']).status, 2);
  assert.equal(cli(['show', 'nope']).status, 2);
  assert.equal(cli(['play']).status, 2);
  assert.equal(cli(['list', '--bogus']).status, 2);
  assert.equal(cli(['frobnicate']).status, 2);
  assert.equal(cli(['rejudge', '--bogus']).status, 2);
  assert.equal(cli(['../selftest']).status, 2);
});

test('no arguments and help print all nine commands', () => {
  for (const args of [[], ['help']]) {
    const { status, stdout } = cli(args);
    assert.equal(status, 0);
    for (const command of ['list', 'show', 'play', 'judge', 'selftest', 'run', 'report', 'rejudge', 'mcp']) assert.match(stdout, new RegExp(`^  ${command}\\b`, 'm'));
  }
});

test('play runs a session through stdin and prints the result', () => {
  const reference = getTicket('branch-01-guest-printer').reference;
  const { status, stdout, stderr } = cli(['play', 'branch-01-guest-printer'], `${[...reference, 'done', 'show configuration'].join('\n')}\n`);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /admin@fw# /);
  assert.match(stdout, /clean/);
  assert.match(stdout, /100/);
  assert.equal(stderr, '');
});

test('the terminal result lists the ticket flows, failed baseline guards and a count of the rest', () => {
  const flow = (name, ok) => ({ name, ok, role: 'guard', want: 'block', got: ok ? 'dropped' : 'through' });
  const format = (flows) => formatResult({ verdict: 'clean', score: 100, flows, hygiene: [], notes: [], diff: { added: [], removed: [] } });
  const failed = format([flow('own flow', true), flow('baseline: held', true), flow('baseline: opened', false)]);
  assert.match(failed, /own flow/);
  assert.match(failed, /FAIL +baseline: opened/);
  assert.doesNotMatch(failed, /baseline: held/);
  assert.match(failed, /^ {2}1 baseline guards held$/m);
  assert.match(format([flow('baseline: a', true), flow('baseline: b', true)]), /^ {2}all 2 baseline guards held$/m);
  assert.doesNotMatch(format([flow('own flow', true)]), /baseline/);
});
