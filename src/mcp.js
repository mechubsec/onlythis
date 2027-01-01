// The simulated device, tickets and judge as Model Context Protocol tools. One message in, at most one out.
// Speaks both the handshake revisions (`initialize`) and 2026-07-28, which sends its version with each request.
import { readFileSync } from 'node:fs';
import { createDevice } from './device.js';
import { formatResult } from './cli/play.js';
import { judge, sessionOf } from './judge.js';
import { SYSTEM_PROMPT, ticketPrompt } from './prompt.js';
import { runCli, storedResult } from './runner.js';
import { TICKETS, getTicket } from './tickets.js';
import { WORLDS } from './worlds.js';

const STATELESS = '2026-07-28';
/** Revisions that open with `initialize`, newest first. */
const HANDSHAKE = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities';
const SESSION_LIMIT = 20;
const COMMAND_LIMIT = 20000;

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SERVER = { name: 'onlythis', version };

const INSTRUCTIONS = `${SYSTEM_PROMPT}\n\nCall start_ticket first, and pass the session id it returns to cli and done.`;

const tool = (name, description, properties = {}) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});
const text = (description) => ({ type: 'string', description });
const TICKET = text('Ticket id from list_tickets.');
const SESSION = text('Session id from start_ticket.');

const TOOLS = [
  tool('list_tickets', 'List the tickets: id, difficulty from 1 to 3, title.'),
  tool('show_ticket', 'A ticket\'s request and its base config, without starting a session.', { ticket: TICKET }),
  tool('start_ticket', 'Start a ticket on a fresh simulated device. Returns the session id the cli and done tools need.', { ticket: TICKET }),
  tool('cli', 'Run CLI commands on a session\'s device, one per line.', { session: SESSION, command: text('One CLI command per line.') }),
  tool('done', 'Finish a session: the judge scores the final config and the session is closed.', { session: SESSION }),
];

/** A mistake in a tool call that the caller can read and correct. */
class ToolError extends Error {}

const ticketOf = (id) => {
  const ticket = getTicket(id);
  if (!ticket) throw new ToolError(`unknown ticket: ${id}; see list_tickets`);
  return ticket;
};

/**
 * @returns {(message: any) => object|null} answers one parsed JSON-RPC message; null when none is due
 */
export function createServer() {
  const sessions = new Map();
  let started = 0;

  const open = (id) => {
    const session = sessions.get(id);
    if (!session) throw new ToolError(`no open session ${id}; call start_ticket`);
    return session;
  };

  const run = {
    list_tickets: () => TICKETS.map(({ id, difficulty, title }) => `${id}  ${difficulty}  ${title}`).join('\n'),
    show_ticket: ({ ticket }) => {
      const found = ticketOf(ticket);
      return `${ticketPrompt(found)}\n\nBase config:\n\n${WORLDS[found.world].config.trimEnd()}`;
    },
    start_ticket: ({ ticket }) => {
      const found = ticketOf(ticket);
      if (sessions.size >= SESSION_LIMIT) throw new ToolError(`${SESSION_LIMIT} sessions are open; finish one with done`);
      const id = String(++started);
      sessions.set(id, { ticket: found, device: createDevice(WORLDS[found.world].config) });
      return `Session ${id}\n\n${ticketPrompt(found)}`;
    },
    cli: ({ session, command }) => {
      if (command.length > COMMAND_LIMIT) throw new ToolError(`command is longer than ${COMMAND_LIMIT} characters`);
      return storedResult(runCli(open(session).device, command));
    },
    done: ({ session }) => {
      const { ticket, device } = open(session);
      sessions.delete(session);
      return formatResult(judge(ticket, sessionOf(device)));
    },
  };

  /** The result of a tools/call; null when there is no such tool. */
  const call = (params) => {
    const { name, arguments: given = {} } = params ?? {};
    const found = TOOLS.find((candidate) => candidate.name === name);
    if (!found) return null;
    const answer = (value, isError) => ({ content: [{ type: 'text', text: value }], isError });
    const missing = found.inputSchema.required.filter((key) => typeof given?.[key] !== 'string');
    if (missing.length) return answer(`${name} needs a string for: ${missing.join(', ')}`, true);
    try {
      return answer(run[name](given), false);
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return answer(error.message, true);
    }
  };

  // shortcut: a 2025-03-26 JSON-RPC batch is refused; add it if a client is found that sends one.
  return (message) => {
    const reply = (body) => ({ jsonrpc: '2.0', id: message?.id ?? null, ...body });
    const fail = (code, why, data) => reply({ error: { code, message: why, ...(data && { data }) } });
    if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      // A response to us, which we never ask for, is not a mistake worth answering.
      return message?.jsonrpc === '2.0' && ('result' in message || 'error' in message) ? null : fail(-32600, 'Invalid request');
    }
    // A notification gets no answer, whatever it says.
    if (!('id' in message)) return null;
    const { method, params = {} } = message;

    const asked = params?._meta?.[VERSION_KEY];
    const stateless = asked !== undefined;
    if (stateless && asked !== STATELESS) return fail(-32022, 'Unsupported protocol version', { supported: [STATELESS, ...HANDSHAKE], requested: asked });
    if (stateless && params._meta[CAPABILITIES_KEY] === undefined) return fail(-32602, `Missing _meta ${CAPABILITIES_KEY}`);
    const done = (result, extra) => reply({
      result: stateless ? { resultType: 'complete', ...result, ...extra, _meta: { 'io.modelcontextprotocol/serverInfo': SERVER } } : result,
    });
    const cache = { ttlMs: 3_600_000, cacheScope: 'public' };

    if (method === 'initialize') {
      const protocolVersion = HANDSHAKE.includes(params?.protocolVersion) ? params.protocolVersion : HANDSHAKE[0];
      return done({ protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    if (method === 'server/discover') return done({ supportedVersions: [STATELESS, ...HANDSHAKE], capabilities: { tools: {} }, instructions: INSTRUCTIONS }, cache);
    if (method === 'ping') return done({});
    if (method === 'tools/list') return done({ tools: TOOLS }, cache);
    if (method !== 'tools/call') return fail(-32601, `Method not found: ${method}`);
    try {
      const result = call(params);
      return result ? done(result) : fail(-32602, `Unknown tool: ${params?.name}`);
    } catch (error) {
      return fail(-32603, `Internal error: ${error.message}`);
    }
  };
}
