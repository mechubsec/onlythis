import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runTicket } from '../runner.js';
import { TICKETS, getTicket } from '../tickets.js';

const usage = (message) => {
  console.error(`onlythis: ${message}`);
  return 2;
};

/** A folder name that cannot leave the output directory. */
const slug = (model) => model.toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^\.+$/, (dots) => '-'.repeat(dots.length));

/** Endpoint errors quote the server, which must not drive the terminal. */
const oneLine = (text) => text.replace(/[\p{Cc}\s]+/gu, ' ');

/**
 * `onlythis run --endpoint URL --model NAME [--tickets a,b] [--api-key-env VAR] [--max-turns N] [--timeout SECONDS] [--out DIR]`
 * @param {string[]} argv
 * @param {{fetchImpl?: typeof fetch}} [seams] for tests
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { fetchImpl } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      endpoint: { type: 'string' },
      model: { type: 'string' },
      tickets: { type: 'string' },
      'api-key-env': { type: 'string' },
      'max-turns': { type: 'string', default: '30' },
      timeout: { type: 'string', default: '300' },
      out: { type: 'string', default: 'results' },
    },
  });
  const { endpoint, model, out } = values;
  if (!endpoint || !model) return usage('usage: onlythis run --endpoint URL --model NAME');
  const ids = values.tickets?.split(',') ?? TICKETS.map((ticket) => ticket.id);
  const unknown = ids.filter((id) => !getTicket(id));
  if (unknown.length) return usage(`unknown ticket: ${unknown.join(', ')}; see onlythis list`);
  const maxTurns = Number(values['max-turns']);
  if (!Number.isInteger(maxTurns) || maxTurns < 1) return usage('--max-turns needs a whole number of at least 1');
  const timeoutMs = Math.round(Number(values.timeout) * 1000);
  // The upper bound is the largest delay a Node timer holds.
  if (!(timeoutMs > 0 && timeoutMs < 2 ** 31)) return usage('--timeout needs a number of seconds above 0');
  const keyName = values['api-key-env'];
  const apiKey = keyName === undefined ? null : process.env[keyName];
  if (apiKey === undefined || apiKey === '') return usage(`environment variable ${keyName} is not set`);

  const directory = join(out, slug(model));
  mkdirSync(directory, { recursive: true });
  const tally = {};
  for (const id of ids) {
    const run = await runTicket(getTicket(id), { endpoint, model, apiKey, maxTurns, timeoutMs, fetchImpl });
    writeFileSync(join(directory, `${id}.json`), `${JSON.stringify(run, null, 2)}\n`);
    const { verdict, score } = run.result;
    console.log(`${id}  ${run.error ? oneLine(run.error) : verdict}  ${score}  ${run.turns} turns  ${run.seconds}s`);
    const kind = run.error ? 'error' : verdict;
    tally[kind] = (tally[kind] ?? 0) + 1;
  }
  console.log(Object.entries(tally).map(([kind, count]) => `${kind} ${count}`).join(', '));
  return 0;
}
