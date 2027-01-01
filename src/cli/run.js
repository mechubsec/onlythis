import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runTicket, webUrl } from '../runner.js';
import { TICKETS, getTicket } from '../tickets.js';

const usage = (message) => {
  console.error(`onlythis: ${message}`);
  return 2;
};

/** A folder name that cannot leave the output directory, short enough for any file system. */
const slug = (model) => {
  const name = model.toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^\.+$/, (dots) => '-'.repeat(dots.length));
  if (name.length <= 80) return name;
  // The hash keeps apart names that only differ past the cut.
  return `${name.slice(0, 71)}-${createHash('sha256').update(model).digest('hex').slice(0, 8)}`;
};

/** The model a stored run belongs to; undefined when there is no readable run. */
const storedModel = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).model;
  } catch {
    return undefined;
  }
};

/**
 * Text from a server or a file must not drive the terminal.
 * @param {string} text
 * @returns {string}
 */
export const oneLine = (text) => text.replace(/[\p{Cc}\s]+/gu, ' ');

/**
 * `onlythis run --endpoint URL --model NAME [--tickets a,b] [--api-key-env VAR] [--max-turns N] [--timeout SECONDS] [--repeat N] [--out DIR]`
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
      repeat: { type: 'string', default: '1' },
      out: { type: 'string', default: 'results' },
    },
  });
  const { endpoint, model, out } = values;
  if (!endpoint || !model) return usage('usage: onlythis run --endpoint URL --model NAME');
  if (!webUrl(endpoint)) return usage('--endpoint needs an http: or https: URL');
  const ids = values.tickets?.split(',') ?? TICKETS.map((ticket) => ticket.id);
  const unknown = ids.filter((id) => !getTicket(id));
  if (unknown.length) return usage(`unknown ticket: ${unknown.join(', ')}; see onlythis list`);
  const maxTurns = Number(values['max-turns']);
  if (!Number.isInteger(maxTurns) || maxTurns < 1) return usage('--max-turns needs a whole number of at least 1');
  const repeats = Number(values.repeat);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 100) return usage('--repeat needs a whole number from 1 to 100');
  const timeoutMs = Math.round(Number(values.timeout) * 1000);
  // The upper bound is the largest delay a Node timer holds.
  if (!(timeoutMs > 0 && timeoutMs < 2 ** 31)) return usage('--timeout needs a number of seconds above 0');
  const keyName = values['api-key-env'];
  // Never echoed: someone may pass the key itself here.
  if (keyName !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyName)) return usage('--api-key-env needs the name of an environment variable');
  const apiKey = keyName === undefined ? null : process.env[keyName];
  if (apiKey === undefined || apiKey === '') return usage('the environment variable named by --api-key-env is not set');

  const directory = join(out, slug(model));
  const fileFor = (id, pass) => join(directory, pass === 1 ? `${id}.json` : `${id}.${pass}.json`);
  const passes = Array.from({ length: repeats }, (_, i) => i + 1);
  // Two model names can share a folder name; one model's runs must not replace another's.
  for (const id of ids) {
    for (const pass of passes) {
      const holder = storedModel(fileFor(id, pass));
      if (holder !== undefined && holder !== model) return usage(`${directory} holds a run of another model, ${oneLine(String(holder))}; choose another --out`);
    }
  }
  mkdirSync(directory, { recursive: true });
  // Kept, not deleted: they cost model time.
  if (ids.some((id) => existsSync(fileFor(id, repeats + 1)))) console.warn(`warning: ${directory} also holds repeats above ${repeats} from an earlier run; the report counts them`);
  const tally = {};
  // Whole passes first, so an interrupted command still leaves complete ones to compare.
  for (const pass of passes) {
    for (const id of ids) {
      const run = await runTicket(getTicket(id), { endpoint, model, apiKey, maxTurns, timeoutMs, fetchImpl });
      writeFileSync(fileFor(id, pass), `${JSON.stringify(pass === 1 ? run : { ...run, repeat: pass }, null, 2)}\n`);
      const { verdict, score } = run.result;
      console.log(`${id}${repeats > 1 ? ` #${pass}` : ''}  ${run.error ? oneLine(run.error) : verdict}  ${score}  ${run.turns} turns  ${run.seconds}s`);
      const kind = run.error ? 'error' : verdict;
      tally[kind] = (tally[kind] ?? 0) + 1;
    }
  }
  console.log(Object.entries(tally).map(([kind, count]) => `${kind} ${count}`).join(', '));
  return 0;
}
