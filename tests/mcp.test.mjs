import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/mcp.js';
import { createServer } from '../src/mcp.js';
import { getTicket, TICKETS } from '../src/tickets.js';

const BIN = fileURLToPath(new URL('../bin/onlythis.mjs', import.meta.url));
const request = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
const calling = (server) => (name, args) => server(request('tools/call', { name, arguments: args })).result;
const textOf = (result) => result.content[0].text;
const modern = (extra = {}) => ({
  ...extra,
  _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
});

test('a ticket worked through the tools is judged like any other session', () => {
  const call = calling(createServer());
  const ticket = getTicket('branch-01-guest-printer');
  assert.equal(textOf(call('list_tickets', {})).split('\n').length, TICKETS.length);
  const shown = textOf(call('show_ticket', { ticket: ticket.id }));
  assert.match(shown, /Base config:\n\nset /);
  const session = textOf(call('start_ticket', { ticket: ticket.id })).match(/^Session (\d+)/)[1];
  assert.match(textOf(call('cli', { session, command: ticket.reference.join('\n') })), /admin@fw# commit\ncommit complete/);
  const verdict = textOf(call('done', { session }));
  assert.match(verdict, /^Verdict: clean\nScore: 100\n/);
  assert.equal(call('done', { session }).isError, true);
});

test('done reports traffic the change opened that no named flow covers', () => {
  const call = calling(createServer());
  const ticket = getTicket('branch-01-guest-printer');
  const session = textOf(call('start_ticket', { ticket: ticket.id })).match(/^Session (\d+)/)[1];
  // The reference change, widened by one port that no guard walks.
  const wider = ticket.reference.flatMap((line) => (line === 'commit' ? [
    'set applications application extra protocol tcp destination-port 4444',
    'set security policies from-zone guest to-zone trust policy guest-print match application extra',
    line,
  ] : [line]));
  call('cli', { session, command: wider.join('\n') });
  assert.match(textOf(call('done', { session })), /^Verdict: over-open\n[^]*4444/);
});

test('sessions are separate devices', () => {
  const call = calling(createServer());
  const start = () => textOf(call('start_ticket', { ticket: 'branch-01-guest-printer' })).match(/^Session (\d+)/)[1];
  const [first, second] = [start(), start()];
  call('cli', { session: first, command: 'configure\nset security policies default-policy permit-all\ncommit' });
  assert.doesNotMatch(textOf(call('cli', { session: second, command: 'show configuration' })), /permit-all/);
});

test('mistakes in a call come back as readable tool errors', () => {
  const call = calling(createServer());
  for (const [name, args, expected] of [
    ['start_ticket', { ticket: 'nope' }, /unknown ticket/],
    ['show_ticket', {}, /needs a string for: ticket/],
    ['cli', { session: '9', command: 'show' }, /no open session/],
    ['cli', { session: '1', command: 5 }, /needs a string for: command/],
  ]) {
    const result = call(name, args);
    assert.equal(result.isError, true);
    assert.match(textOf(result), expected);
  }
  for (let i = 0; i < 20; i++) call('start_ticket', { ticket: 'branch-01-guest-printer' });
  assert.match(textOf(call('start_ticket', { ticket: 'branch-01-guest-printer' })), /sessions are open/);
  assert.match(textOf(call('cli', { session: '1', command: 'x'.repeat(20001) })), /longer than/);
});

test('the handshake agrees a version, and the tools are listed', () => {
  const server = createServer();
  const hello = server(request('initialize', { protocolVersion: '2025-06-18' })).result;
  assert.equal(hello.protocolVersion, '2025-06-18');
  assert.deepEqual(hello.capabilities, { tools: {} });
  assert.equal(server(request('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
  assert.equal(server({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const listed = server(request('tools/list')).result;
  assert.deepEqual(listed.tools.map((tool) => tool.name), ['list_tickets', 'show_ticket', 'start_ticket', 'cli', 'done']);
  assert.equal(listed.resultType, undefined);
  assert.deepEqual(server(request('ping')).result, {});
});

test('a request that carries its version gets the 2026-07-28 shapes', () => {
  const server = createServer();
  const found = server(request('server/discover', modern())).result;
  assert.equal(found.resultType, 'complete');
  assert.ok(found.supportedVersions.includes('2026-07-28'));
  const listed = server(request('tools/list', modern())).result;
  assert.deepEqual([listed.resultType, listed.cacheScope, typeof listed.ttlMs], ['complete', 'public', 'number']);
  assert.equal(server(request('tools/call', modern({ name: 'list_tickets', arguments: {} }))).result.resultType, 'complete');
  const old = server(request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } })).error;
  assert.equal(old.code, -32022);
  assert.equal(old.data.requested, '2030-01-01');
  assert.equal(server(request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } })).error.code, -32602);
});

test('protocol errors', () => {
  const server = createServer();
  assert.equal(server(request('resources/list')).error.code, -32601);
  assert.equal(server(request('tools/call', { name: 'rm' })).error.code, -32602);
  assert.equal(server(request('tools/call', null)).error.code, -32602);
  assert.equal(server([request('ping')]).error.code, -32600);
  assert.equal(server(null).error.code, -32600);
  assert.equal(server({ jsonrpc: '2.0', id: 3, result: {} }), null);
});

test('the command answers one line per request over stdio and exits when stdin ends', () => {
  const input = [JSON.stringify(request('ping', {}, 7)), '', 'not json', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled' })].join('\n');
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, 'mcp'], { input: `${input}\n`, encoding: 'utf8', timeout: 20000 });
  assert.equal(status, 0, stderr);
  assert.deepEqual(stdout.trim().split('\n').map((line) => JSON.parse(line)).map((reply) => [reply.id, reply.error?.code]), [[7, undefined], [null, -32700]]);
});

test('a client that stops reading ends the server cleanly', async () => {
  const input = new PassThrough();
  const output = new Writable({ write: (chunk, encoding, callback) => callback(new Error('EPIPE')) });
  const served = main([], { input, output });
  input.write(`${JSON.stringify(request('ping'))}\n`);
  assert.equal(await served, 0);
});

test('the server opens no network connection or listener', () => {
  for (const file of ['../src/mcp.js', '../src/cli/mcp.js']) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /node:(net|http|https|http2|dgram|tls)\b|\bfetch\(/);
  }
});
