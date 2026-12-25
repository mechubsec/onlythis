// Lets any OpenAI-compatible chat model work a ticket through the simulated CLI.

import { createDevice } from './device.js';
import { judge, sessionOf } from './judge.js';
import { SYSTEM_PROMPT, ticketPrompt } from './prompt.js';
import { WORLDS } from './worlds.js';

const NUDGE = 'Use the cli tool, or call done when you are finished.';
const OUTPUT_LIMIT = 8000;
const CUT_NOTE = '\n[output cut at 8,000 characters]';
const BODY_LIMIT = 300;

const tool = (name, description, argument) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties: { [argument]: { type: 'string' } }, required: [argument] } },
});
const TOOLS = [
  tool('cli', 'Run CLI commands on the device, one per line.', 'command'),
  tool('done', 'Finish the ticket.', 'summary'),
];

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** A tool call as the transcript keeps it: parsed arguments, or the raw text when it is not JSON. */
const transcribed = (call) => {
  const raw = call?.function?.arguments;
  const parsed = parseJson(raw);
  return { name: call?.function?.name, arguments: parsed === undefined ? raw : parsed };
};

const webUrl = (endpoint) => {
  try {
    const url = new URL(endpoint);
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

const scrub = (text, secrets) => secrets.filter(Boolean).reduce((clean, secret) => clean.replaceAll(secret, '[redacted]'), text);

/** Run each line the way a terminal would show it, prompt included. */
function runCli(device, command) {
  const shown = command.split('\n').flatMap((line) => {
    const prompt = device.prompt;
    return device.execAll(line).map((entry) => [`${prompt}${entry.command}`, entry.output].filter(Boolean).join('\n'));
  }).join('\n');
  return shown.length > OUTPUT_LIMIT ? shown.slice(0, OUTPUT_LIMIT - CUT_NOTE.length) + CUT_NOTE : shown;
}

/** One request. Returns `{ message, usage }` or `{ error }`; never throws. */
async function complete(url, { apiKey, timeoutMs, fetchImpl, secrets }, body) {
  let response;
  let text;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    if (error.name === 'TimeoutError') return { error: `timeout: no response within ${timeoutMs / 1000}s` };
    // Only the code of the cause: its message names the host.
    const code = error.cause?.code;
    return { error: scrub(`request failed: ${error.message}${code ? ` (${code})` : ''}`, secrets) };
  }
  // Scrub before cutting, so no half of a key survives the cut.
  const excerpt = scrub(text, secrets).slice(0, BODY_LIMIT);
  if (!response.ok) return { error: `HTTP ${response.status}: ${excerpt}` };
  const data = parseJson(text);
  const message = data?.choices?.[0]?.message;
  const toolCalls = message?.tool_calls;
  if (!message || (toolCalls && !Array.isArray(toolCalls))) return { error: `bad response: ${excerpt}` };
  return { message, usage: data.usage };
}

/**
 * Run one ticket against a chat-completions endpoint. Never throws for endpoint or model faults.
 * @param {object} ticket
 * @param {object} options
 * @param {string} options.endpoint base URL such as `http://host:11434/v1`
 * @param {string} options.model
 * @param {string|null} [options.apiKey]
 * @param {number} [options.maxTurns] assistant turns
 * @param {number} [options.temperature]
 * @param {number} [options.timeoutMs] per request
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(entry: object) => void} [options.onEvent] called with each transcript entry
 * @returns {Promise<object>} the run record; holds neither the endpoint nor the key
 */
export async function runTicket(ticket, { endpoint, model, apiKey = null, maxTurns = 30, temperature = 0, timeoutMs = 300000, fetchImpl = fetch, onEvent = () => {} }) {
  const started = Date.now();
  const device = createDevice(WORLDS[ticket.world].config);
  const url = webUrl(endpoint);
  const secrets = [apiKey, endpoint, endpoint.replace(/\/+$/, ''), url?.host, url?.hostname];
  const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
  const transcript = [];
  const usage = { promptTokens: 0, completionTokens: 0 };
  let turns = 0;
  let silent = 0;
  let malformed = 0;
  let finished = false;
  let ranCli = false;
  let error = url ? null : 'endpoint must be an http: or https: URL';

  const record = (message, entry) => {
    messages.push(message);
    transcript.push(entry);
    onEvent(entry);
  };
  const say = (content) => record({ role: 'user', content }, { role: 'user', content });

  const answer = (call) => {
    const name = call?.function?.name;
    if (name !== 'cli' && name !== 'done') return `error: unknown tool '${name}'. Use cli or done.`;
    const args = parseJson(call.function.arguments || '{}');
    if (!args || typeof args !== 'object' || (name === 'cli' && typeof args.command !== 'string')) {
      malformed++;
      if (malformed > 1) error = 'malformed tool arguments repeated twice';
      return `error: the arguments of ${name} are not valid. Send a JSON object such as {"${name === 'cli' ? 'command' : 'summary'}": "…"}.`;
    }
    if (name === 'cli') {
      ranCli = true;
      return runCli(device, args.command);
    }
    finished = true;
    return 'ok';
  };

  say(ticketPrompt(ticket));
  while (!error && !finished) {
    if (turns >= maxTurns) {
      error = 'turn limit reached';
      break;
    }
    const reply = await complete(`${endpoint.replace(/\/+$/, '')}/chat/completions`, { apiKey, timeoutMs, fetchImpl, secrets },
      { model, messages, tools: TOOLS, tool_choice: 'auto', temperature });
    if (reply.error) {
      error = reply.error;
      break;
    }
    turns++;
    usage.promptTokens += reply.usage?.prompt_tokens ?? 0;
    usage.completionTokens += reply.usage?.completion_tokens ?? 0;
    const { message } = reply;
    const toolCalls = message.tool_calls ?? [];
    record(message, {
      role: 'assistant',
      content: message.content ?? null,
      ...(toolCalls.length && { toolCalls: toolCalls.map(transcribed) }),
    });
    if (!toolCalls.length) {
      silent++;
      if (silent === 1) {
        say(NUDGE);
        continue;
      }
      // Many models finish in words; what counts is the state they left the firewall in.
      if (!ranCli) error = 'no tool calls';
      break;
    }
    silent = 0;
    for (const call of toolCalls) {
      const content = answer(call);
      record({ role: 'tool', tool_call_id: call?.id, content }, { role: 'tool', name: call?.function?.name, content });
    }
  }

  const run = {
    schema: 1,
    model,
    ticket: ticket.id,
    startedAt: new Date(started).toISOString(),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    turns,
    usage,
    error,
    result: judge(ticket, sessionOf(device)),
    transcript,
  };
  // A server can echo what it was sent, so the whole record is scrubbed of the key and the URL.
  const clean = (text) => scrub(text, [apiKey, endpoint]);
  const scrubbed = JSON.parse(JSON.stringify(run), (name, value) => {
    if (typeof value === 'string') return clean(value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    // Parsed tool arguments can carry an echo in a property name too.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), item]));
  });
  // The one trusted string: the caller's own model name.
  return { ...scrubbed, model };
}

/**
 * Run tickets one after another.
 * @param {object[]} tickets
 * @param {object} options as for runTicket
 * @returns {Promise<object[]>} one run record per ticket
 */
export async function runAll(tickets, options) {
  const runs = [];
  for (const ticket of tickets) runs.push(await runTicket(ticket, options));
  return runs;
}
