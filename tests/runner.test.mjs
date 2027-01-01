import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/run.js';
import { runAll, runTicket } from '../src/runner.js';
import { TICKETS, getTicket } from '../src/tickets.js';

const ticket = getTicket('branch-01-guest-printer');
const ENDPOINT = 'http://secret-host.example:1234/v1';

const call = (name, args, id = name) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const cli = (command, id) => call('cli', { command }, id);
const done = call('done', { summary: 'finished' });
const calls = (...toolCalls) => ({ role: 'assistant', content: null, tool_calls: toolCalls });
const text = (content) => ({ role: 'assistant', content });

/** A scripted model: each request gets the next message; the last one repeats. */
function scripted(...messages) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    const message = messages[Math.min(requests.length, messages.length) - 1];
    return new Response(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
  };
  return { fetchImpl, requests };
}

const run = (fetchImpl, options = {}) => runTicket(ticket, { endpoint: ENDPOINT, model: 'm', fetchImpl, ...options });
const toolResults = (result) => result.transcript.filter((entry) => entry.role === 'tool').map((entry) => entry.content);

test('the reference commands then done score clean', async () => {
  const model = scripted(calls(cli(ticket.reference.join('\n'))), calls(done));
  const result = await run(model.fetchImpl);
  assert.equal(result.result.verdict, 'clean');
  assert.equal(result.error, null);
  assert.equal(result.schema, 1);
  assert.equal(result.ticket, ticket.id);
  assert.equal(result.turns, 2);
  assert.deepEqual(result.usage, { promptTokens: 20, completionTokens: 4 });
  assert.equal(result.transcript[0].role, 'user');
  assert.equal(result.transcript[1].toolCalls[0].name, 'cli');
  assert.equal(result.transcript[2].name, 'cli');
  assert.deepEqual(model.requests[1].body.messages[2], calls(cli(ticket.reference.join('\n'))), 'sent back as received');
  assert.equal(model.requests[1].body.messages[3].tool_call_id, 'cli');
});

test('several calls in one message are answered in order, and done does not skip cli', async () => {
  const model = scripted(calls(done, cli('configure', 'a'), cli('exit', 'b')));
  const result = await run(model.fetchImpl);
  assert.equal(model.requests.length, 1);
  assert.equal(toolResults(result).length, 3);
  assert.match(toolResults(result)[1], /^admin@fw> configure\n/);
  assert.match(toolResults(result)[2], /^admin@fw# exit\n/);
});

test('the cli tool result shows prompt, command and output, cut at 8,000 characters', async () => {
  const short = await run(scripted(calls(cli('configure\n\nexit')), calls(done)).fetchImpl);
  assert.equal(toolResults(short)[0], 'admin@fw> configure\nEntering configuration mode\nadmin@fw# exit\nExiting configuration mode');
  const long = await run(scripted(calls(cli('show configuration\n'.repeat(20))), calls(done)).fetchImpl);
  assert.equal(toolResults(long)[0].length, 8000);
  assert.match(toolResults(long)[0], /\n\[output cut at 8,000 characters\]$/);
});

test('plain text twice: one nudge, then no tool calls', async () => {
  const result = await run(scripted(text('hello')).fetchImpl);
  const nudges = result.transcript.filter((entry) => entry.content === 'Use the cli tool, or call done when you are finished.');
  assert.equal(nudges.length, 1);
  assert.equal(result.error, 'no tool calls');
  assert.equal(result.turns, 2);
  assert.ok(result.result.verdict);
});

test('after cli calls, two replies without a tool call end the session normally', async () => {
  for (const last of [text('All done.'), text(''), { role: 'assistant', content: null }]) {
    const model = scripted(calls(cli(ticket.reference.join('\n'))), text('I made the change.'), last);
    const result = await run(model.fetchImpl);
    assert.equal(result.error, null);
    assert.equal(result.result.verdict, 'clean');
    assert.equal(result.turns, 3);
  }
});

test('transcript arguments are an object for valid JSON and the raw string otherwise', async () => {
  const model = scripted(calls(cli('help'), call('cli', '{nope', 'bad')), calls(done));
  const [valid, invalid] = (await run(model.fetchImpl)).transcript[1].toolCalls;
  assert.deepEqual(valid.arguments, { command: 'help' });
  assert.equal(invalid.arguments, '{nope');
});

test('never calling done stops at maxTurns and is judged like any session', async () => {
  const model = scripted(calls(cli('help')));
  const result = await run(model.fetchImpl, { maxTurns: 3 });
  assert.equal(result.error, null);
  assert.equal(result.turns, 3);
  assert.equal(model.requests.length, 3);
  assert.ok(result.result.verdict);
  assert.equal(result.result.notes.at(-1), 'The session hit the turn limit of 3 turns.');
});

test('running out of turns without ever running cli is still an error', async () => {
  for (const reply of [text('hello'), calls(call('look', '{}')), calls(call('cli', '{nope'))]) {
    const result = await run(scripted(reply).fetchImpl, { maxTurns: 1 });
    assert.equal(result.error, 'no tool calls');
    assert.deepEqual(result.result.notes, []);
  }
});

test('done on the last allowed turn is not a turn limit', async () => {
  const result = await run(scripted(calls(done)).fetchImpl, { maxTurns: 1 });
  assert.deepEqual(result.result.notes, []);
});

test('HTTP failure keeps the status and at most 300 characters of body', async () => {
  const result = await run(async () => new Response('x'.repeat(1000), { status: 500 }));
  assert.equal(result.error, `HTTP 500: ${'x'.repeat(300)}`);
  assert.ok(result.result.verdict);
});

test('a timeout, a failed connection and a bad body are error results', async () => {
  const timeout = await run(async () => { throw new DOMException('aborted', 'TimeoutError'); }, { timeoutMs: 5000 });
  assert.match(timeout.error, /timeout.*5s/);
  const refused = await run(async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); });
  assert.equal(refused.error, 'request failed: fetch failed (ECONNREFUSED)');
  for (const body of ['<html>', '{}', 'null', '{"choices":[{"message":{"tool_calls":5}}]}']) {
    const result = await run(async () => new Response(body));
    assert.match(result.error, /^bad response: /, body);
  }
});

test('malformed tool arguments are reported to the model, then end the run', async () => {
  const model = scripted(calls(call('cli', '{nope')), calls(call('cli', '{"cmd":"help"}')), calls(done));
  const result = await run(model.fetchImpl);
  assert.match(toolResults(result)[0], /not valid/);
  assert.match(result.error, /malformed tool arguments/);
  assert.equal(model.requests.length, 2);
});

test('the request shape, and Authorization only with a key', async () => {
  const model = scripted(calls(done));
  await run(model.fetchImpl);
  await run(model.fetchImpl, { apiKey: 'k', endpoint: `${ENDPOINT}/` });
  const [bare, keyed] = model.requests;
  assert.equal(bare.url, `${ENDPOINT}/chat/completions`);
  assert.equal(keyed.url, `${ENDPOINT}/chat/completions`);
  assert.deepEqual(Object.keys(bare.body).sort(), ['messages', 'model', 'temperature', 'tool_choice', 'tools']);
  assert.equal(bare.body.tool_choice, 'auto');
  assert.equal(bare.body.temperature, 0);
  assert.deepEqual(bare.body.tools.map((tool) => tool.function.name), ['cli', 'done']);
  assert.equal(bare.init.redirect, 'error');
  assert.ok(bare.init.signal);
  assert.equal(bare.init.headers.Authorization, undefined);
  assert.equal(keyed.init.headers.Authorization, 'Bearer k');
});

test('neither endpoint nor key reaches the result, even when the server echoes them', async () => {
  const options = { apiKey: 'sk-test-secret' };
  const echo = `${'y'.repeat(290)} sk-test-secret at ${ENDPOINT} secret-host.example`;
  const failed = await run(async () => new Response(echo, { status: 401 }), options);
  const echoed = await run(scripted(calls(cli(`${ENDPOINT} sk-test-secret`)), calls(done)).fetchImpl, options);
  const keyed = await run(scripted(calls(call('cli', { command: 'help', 'sk-test-secret': ENDPOINT })), calls(done)).fetchImpl, options);
  for (const result of [failed, echoed, keyed]) assert.doesNotMatch(JSON.stringify(result), /secret-host|sk-test|secret/);
});

test('a property named model is scrubbed; only the top-level model is kept', async () => {
  const model = scripted(calls(call('cli', { command: 'help', model: 'sk-test-secret' })), calls(done));
  const result = await run(model.fetchImpl, { apiKey: 'sk-test-secret', model: 'the-model' });
  assert.doesNotMatch(JSON.stringify(result), /sk-test-secret/);
  assert.equal(result.model, 'the-model');
});

test('a key with a newline inside never reaches the error text', async () => {
  // Real fetch rejects such a header and quotes the whole value in its message.
  const result = await run(async (url, init) => new Headers(init.headers), { apiKey: 'sk-aaa\nbbb\n' });
  assert.match(result.error, /^request failed: /);
  assert.doesNotMatch(JSON.stringify(result), /sk-aaa|bbb/);
});

test('a key is trimmed before it is sent and scrubbed; a blank one is no key', async () => {
  const model = scripted(text('you sent sk-test-secret'));
  const result = await run(model.fetchImpl, { apiKey: 'sk-test-secret\r' });
  assert.equal(model.requests[0].init.headers.Authorization, 'Bearer sk-test-secret');
  assert.doesNotMatch(JSON.stringify(result), /sk-test-secret/);
  const blank = scripted(calls(done));
  await run(blank.fetchImpl, { apiKey: ' \r\n' });
  assert.equal(blank.requests[0].init.headers.Authorization, undefined);
});

test('the record never holds the URL or host:port; a bare hostname the model wrote stays', async () => {
  const said = 'on SECRET-HOST.example:1234, at http://secret-host.example:1234/v1, about secret-host.example';
  const result = await run(scripted(text(said)).fetchImpl, { endpoint: `${ENDPOINT}/` });
  assert.doesNotMatch(JSON.stringify(result), /:1234|http:/i);
  assert.match(result.transcript[1].content, /about secret-host\.example$/);
});

test('a default port that the endpoint writes out is scrubbed with its host', async () => {
  const result = await run(scripted(text('on secret-host.example:443')).fetchImpl, { endpoint: 'https://secret-host.example:443/v1' });
  assert.doesNotMatch(JSON.stringify(result), /:443/);
});

test('a default port written in the endpoint does not leave the URL without it behind', async () => {
  const echo = 'at http://Secret-Host.example/v1 or http://secret-host.example';
  for (const endpoint of ['http://secret-host.example:80/v1/', 'https://secret-host.example:443/v1']) {
    const said = endpoint.startsWith('https') ? echo.replaceAll('http:', 'https:') : echo;
    const answered = await run(scripted(text(said)).fetchImpl, { endpoint });
    const failed = await run(async () => new Response(said, { status: 500 }), { endpoint });
    for (const result of [answered, failed]) assert.doesNotMatch(JSON.stringify(result), /secret-host/i);
  }
});

test('error text loses the hostname in any letter case', async () => {
  const result = await run(async () => new Response('proxy Secret-Host.EXAMPLE refused', { status: 502 }));
  assert.equal(result.error, 'HTTP 502: proxy [redacted] refused');
});

test('a short hostname does not corrupt the record', async () => {
  const dcTicket = TICKETS.find((candidate) => candidate.id.startsWith('dc-'));
  for (const endpoint of ['http://dc:11434/v1', 'http://or:11434/v1']) {
    const model = scripted(calls(cli('help')), calls(done));
    const result = await runTicket(dcTicket, { endpoint, model: 'dc-or', fetchImpl: model.fetchImpl });
    assert.equal(result.ticket, dcTicket.id);
    assert.equal(result.result.ticket, dcTicket.id);
    assert.equal(result.model, 'dc-or');
    assert.ok(Object.hasOwn(result, 'error'));
    assert.doesNotMatch(JSON.stringify(result), /redacted/);
  }
});

test('a tool name or token count that cannot be converted is a bad response, not a throw', async () => {
  const hostile = { toString: null, valueOf: null };
  const named = await run(scripted(calls({ id: 'a', function: { name: hostile, arguments: '{}' } })).fetchImpl);
  const counted = await run(async () => new Response(JSON.stringify({ choices: [{ message: text('hi') }], usage: { prompt_tokens: hostile } })));
  for (const result of [named, counted]) {
    assert.match(result.error, /^bad response: /);
    assert.ok(result.result.verdict);
  }
});

test('a key across the output cut leaves no part behind', async () => {
  // The prompt is 10 characters, so the key straddles the cut.
  const command = `${'a'.repeat(7950)}sk-test-secret`;
  const result = await run(scripted(calls(cli(command)), calls(done)).fetchImpl, { apiKey: 'sk-test-secret' });
  assert.equal(toolResults(result)[0].length, 8000);
  assert.doesNotMatch(JSON.stringify(result), /sk-t/);
});

test('oversized or deeply nested tool arguments are malformed, not a crash', async () => {
  const nested = (depth) => '['.repeat(depth) + ']'.repeat(depth);
  for (const args of [nested(100000), nested(9000), JSON.stringify({ command: 'x'.repeat(20000) })]) {
    const result = await run(scripted(calls(call('done', args))).fetchImpl);
    assert.match(result.error, /malformed tool arguments/);
    assert.equal(result.transcript[1].toolCalls[0].arguments, args.slice(0, 8000));
  }
  const body = `{"choices":[{"message":{"content":${nested(9000)}}}]}`;
  assert.match((await run(async () => new Response(body))).error, /^bad response: /);
});

test('content and names that are not strings are stored as text, so no key hides in a property name', async () => {
  const apiKey = 'sk-test-private-key';
  const hidden = { [apiKey]: 'echo' };
  const content = await run(scripted(text(hidden)).fetchImpl, { apiKey });
  assert.equal(content.transcript[1].content, '{"[redacted]":"echo"}');
  const named = await run(scripted(calls({ id: 'a', function: { name: hidden, arguments: '{}' } }), calls(done)).fetchImpl, { apiKey });
  assert.equal(named.transcript[1].toolCalls[0].name, '{"[redacted]":"echo"}');
  assert.equal(named.transcript[2].name, '{"[redacted]":"echo"}');
  for (const result of [content, named]) assert.doesNotMatch(JSON.stringify(result), /sk-test/);
});

test('a key that JSON escapes is found in structures, error bodies and raw arguments', async () => {
  const apiKey = 'private"key\\123';
  const escaped = JSON.stringify(apiKey).slice(1, -1);
  const echo = [{ type: 'text', text: apiKey, [apiKey]: 1 }];
  const structured = await run(scripted(text(echo)).fetchImpl, { apiKey });
  assert.equal(structured.transcript[1].content, '[{"type":"text","text":"[redacted]","[redacted]":1}]');
  const failed = await run(async () => new Response(JSON.stringify({ error: apiKey }), { status: 401 }), { apiKey });
  const unparsed = await run(scripted(calls(call('cli', `{"command":"${escaped}"`)), calls(done)).fetchImpl, { apiKey });
  for (const result of [structured, failed, unparsed]) {
    // Every string in the record, as a reader of the file gets it back.
    JSON.parse(JSON.stringify(result), (name, value) => {
      for (const part of [name, String(value)]) assert.ok(!part.includes(apiKey) && !part.includes(escaped), part);
      return value;
    });
  }
});

test('an endpoint that is not http or https is never requested', async () => {
  for (const endpoint of ['file:///etc/passwd', 'not a url']) {
    let requests = 0;
    const result = await run(async () => { requests++; }, { endpoint });
    assert.equal(requests, 0);
    assert.match(result.error, /http: or https:/);
    assert.ok(result.result.verdict);
  }
});

test('runAll returns one result per ticket', async () => {
  const results = await runAll([ticket, ticket], { endpoint: ENDPOINT, model: 'm', fetchImpl: scripted(calls(done)).fetchImpl });
  assert.equal(results.length, 2);
});

/** Run the command with stdout and stderr captured. */
async function command(t, argv, fetchImpl) {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const code = await main(argv, { fetchImpl });
  t.mock.restoreAll();
  return { code, output: lines.join('\n') };
}

const temporary = (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'onlythis-run-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

test('run: usage errors make no request and write nothing', async (t) => {
  const out = join(temporary(t), 'out');
  const base = ['--endpoint', ENDPOINT, '--model', 'm', '--out', out];
  const model = scripted(calls(done));
  for (const argv of [
    [...base, '--tickets', `${ticket.id},nope`],
    [...base, '--max-turns', '0'],
    [...base, '--repeat', '0'],
    [...base, '--repeat', '1.5'],
    [...base, '--repeat', '101'],
    [...base, '--timeout', 'soon'],
    [...base, '--api-key-env', 'ONLYTHIS_UNSET_KEY'],
    ['--model', 'm', '--out', out],
  ]) assert.equal((await command(t, argv, model.fetchImpl)).code, 2, argv.join(' '));
  assert.equal(model.requests.length, 0);
  assert.equal(existsSync(out), false);
});

test('run: a bad endpoint or key variable is a usage error that echoes no value', async (t) => {
  const out = join(temporary(t), 'out');
  const model = scripted(calls(done));
  for (const argv of [
    ['--endpoint', 'notaurl', '--model', 'm'],
    ['--endpoint', 'ftp://host/v1', '--model', 'm'],
    ['--endpoint', ENDPOINT, '--model', 'm', '--api-key-env', 'sk-pasted-key'],
    ['--endpoint', ENDPOINT, '--model', 'm', '--api-key-env', 'sk_pasted_key'],
  ]) {
    const { code, output } = await command(t, [...argv, '--out', out], model.fetchImpl);
    assert.equal(code, 2, argv.join(' '));
    assert.doesNotMatch(output, /pasted|notaurl|\n/);
  }
  assert.equal(model.requests.length, 0);
  assert.equal(existsSync(out), false);
});

test('run: long model names get folders of 80 characters that do not collide', async (t) => {
  const out = temporary(t);
  for (const model of [`${'m'.repeat(1000)}a`, `${'m'.repeat(1000)}b`]) {
    const argv = ['--endpoint', ENDPOINT, '--model', model, '--tickets', ticket.id, '--out', out];
    assert.equal((await command(t, argv, scripted(calls(done)).fetchImpl)).code, 0);
  }
  const folders = readdirSync(out);
  assert.equal(folders.length, 2);
  for (const folder of folders) assert.match(folder, /^m{71}-[0-9a-f]{8}$/);
});

test('run: a folder that holds another model\'s run is refused before any request', async (t) => {
  const out = temporary(t);
  const base = ['--endpoint', ENDPOINT, '--tickets', ticket.id, '--out', out];
  assert.equal((await command(t, [...base, '--model', 'org/model'], scripted(calls(done)).fetchImpl)).code, 0);
  const file = join(out, 'org-model', `${ticket.id}.json`);
  const before = readFileSync(file, 'utf8');
  const other = scripted(calls(done));
  const { code, output } = await command(t, [...base, '--model', 'org-model'], other.fetchImpl);
  assert.equal(code, 2);
  assert.match(output, /holds a run of another model, org\/model; choose another --out/);
  assert.equal(other.requests.length, 0);
  assert.equal(readFileSync(file, 'utf8'), before);
  // The same model may run its ticket again.
  assert.equal((await command(t, [...base, '--model', 'org/model'], scripted(calls(done)).fetchImpl)).code, 0);
});

test('run: writes one file per ticket under the model slug and prints a tally', async (t) => {
  const out = temporary(t);
  process.env.ONLYTHIS_TEST_KEY = 'sk-test-secret';
  t.after(() => delete process.env.ONLYTHIS_TEST_KEY);
  const model = scripted(calls(cli(ticket.reference.join('\n'))), calls(done));
  const argv = ['--endpoint', ENDPOINT, '--model', 'Org/Model:7b', '--tickets', ticket.id, '--api-key-env', 'ONLYTHIS_TEST_KEY', '--out', out];
  const { code, output } = await command(t, argv, model.fetchImpl);
  assert.equal(code, 0);
  assert.equal(model.requests[0].init.headers.Authorization, 'Bearer sk-test-secret');
  const file = readFileSync(join(out, 'org-model-7b', `${ticket.id}.json`), 'utf8');
  assert.equal(JSON.parse(file).result.verdict, 'clean');
  assert.match(output, new RegExp(`^${ticket.id}  clean  100  2 turns  [\\d.]+s\\nclean 1$`));
  assert.doesNotMatch(file + output, /secret/);
});

test('run: a model name of dots stays inside the output folder; errors are one clean line', async (t) => {
  const root = temporary(t);
  const out = join(root, 'out');
  const failing = async () => new Response('bad\n\u001b[2Jthing', { status: 500 });
  const { output } = await command(t, ['--endpoint', ENDPOINT, '--model', '..', '--tickets', ticket.id, '--out', out], failing);
  assert.deepEqual(readdirSync(root), ['out']);
  assert.deepEqual(readdirSync(out), ['--']);
  assert.match(output, /HTTP 500: bad \[2Jthing  \d+  0 turns/);
  assert.match(output, /\nerror 1$/);
});

test('run: --repeat writes a file per pass and warns about higher passes left behind', async (t) => {
  const out = temporary(t);
  const base = ['--endpoint', ENDPOINT, '--model', 'm', '--tickets', ticket.id, '--out', out];
  const warn = t.mock.method(console, 'warn', () => {});
  const repeated = await command(t, [...base, '--repeat', '2'], scripted(calls(done), calls(done)).fetchImpl);
  assert.equal(repeated.code, 0);
  assert.match(repeated.output, / #1 [\s\S]* #2 /);
  assert.deepEqual(readdirSync(join(out, 'm')).sort(), [`${ticket.id}.2.json`, `${ticket.id}.json`]);
  const stored = (name) => JSON.parse(readFileSync(join(out, 'm', name), 'utf8'));
  assert.equal(stored(`${ticket.id}.json`).repeat, undefined);
  assert.equal(stored(`${ticket.id}.2.json`).repeat, 2);
  const again = t.mock.method(console, 'warn', () => {});
  await command(t, base, scripted(calls(done)).fetchImpl);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(again.mock.callCount(), 1);
});
