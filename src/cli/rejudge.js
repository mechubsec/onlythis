// `onlythis rejudge [DIR]`: score stored runs again with the current tickets, without the model.
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { oneLine } from './run.js';
import { createDevice } from '../device.js';
import { judge, sessionOf } from '../judge.js';
import { REFUSED_ARGUMENTS, TURN_LIMIT_NOTE, runCli, storedResult } from '../runner.js';
import { getTicket } from '../tickets.js';
import { WORLDS } from '../worlds.js';

const USAGE = 'usage: onlythis rejudge [DIR]';

const entriesOf = (directory) => {
  try {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
};

/** DIR/<model>/<ticket>.json, the files `report` reads. */
const runFiles = (directory) => entriesOf(directory)
  .filter((entry) => entry.isDirectory())
  .flatMap((folder) => entriesOf(join(directory, folder.name))
    .filter((entry) => entry.name.endsWith('.json') && !entry.isDirectory())
    .map((entry) => join(directory, folder.name, entry.name)));

/** Whether the stored answer shows that the call was never put to the device. */
const neverRan = (call, content) => content.startsWith(REFUSED_ARGUMENTS)
  || (call.name !== 'cli' && (content.startsWith('error: unknown tool ') || (call.name === 'done' && content === 'ok')));

/** Run the transcript's commands on a fresh device; null when it answers differently than it did. */
function replay(ticket, transcript) {
  const device = createDevice(WORLDS[ticket.world].config);
  let calls = [];
  let typed;
  for (const entry of transcript) {
    const line = typed;
    typed = entry.role === 'user' ? entry.content : undefined;
    // A human run has no tool calls: the answer follows the line that was typed.
    if (entry.role === 'tool' && typeof line === 'string') {
      if (device.exec(line).output !== entry.content) return null;
      continue;
    }
    if (entry.role === 'assistant') calls = [...(entry.toolCalls ?? [])];
    if (entry.role !== 'tool') continue;
    // Only answered calls ran, in the order they were asked.
    const call = calls.shift();
    if (call && neverRan(call, String(entry.content))) continue;
    const command = call?.arguments?.command;
    // Judging a device that missed a command would overwrite a good result with a wrong one.
    if (call?.name !== 'cli' || typeof command !== 'string') throw new Error('a tool entry matches no command');
    if (storedResult(runCli(device, command)) !== entry.content) return null;
  }
  return device;
}

/** Judge one file again. Returns how it went and, for a changed score, the line to print. */
function rejudge(path, findTicket) {
  if (lstatSync(path).isSymbolicLink()) throw new Error('is a symbolic link');
  const run = JSON.parse(readFileSync(path, 'utf8'));
  if (run?.schema !== 1 || typeof run.model !== 'string' || !run.result || !Array.isArray(run.transcript)) throw new Error('not a schema 1 run file');
  const ticket = findTicket(run.ticket);
  if (!ticket) throw new Error('unknown ticket');
  const device = replay(ticket, run.transcript);
  if (!device) return { kind: 'diverged' };
  const result = judge(ticket, sessionOf(device));
  // The judge cannot know how the session ended; only the stored run does.
  result.notes.push(...(run.result.notes ?? []).filter((note) => String(note).startsWith(TURN_LIMIT_NOTE)));
  const { verdict, score } = run.result;
  const changed = result.verdict !== verdict || result.score !== score;
  if (JSON.stringify(result) !== JSON.stringify(run.result)) {
    // Renamed into place: a run cost model time, and a half-written file would lose it.
    // 'wx' after removing: never write through something already sitting at that name.
    rmSync(`${path}.tmp`, { force: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify({ ...run, result }, null, 2)}\n`, { flag: 'wx' });
    renameSync(`${path}.tmp`, path);
  }
  return { kind: changed ? 'changed' : 'unchanged', line: changed && `${run.model} ${run.ticket} ${verdict} ${score} -> ${result.verdict} ${result.score}` };
}

/**
 * Run the rejudge command.
 * @param {string[]} argv arguments after the command name
 * @param {{findTicket?: (id: string) => object|undefined}} [seams] the ticket pack, for tests
 * @returns {number} exit code: 1 when any run diverged
 */
export function main(argv, { findTicket = getTicket } = {}) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  const [directory = 'results', ...extra] = positionals;
  const paths = extra.length ? [] : runFiles(directory);
  if (!paths.length) {
    console.error(extra.length ? USAGE : `onlythis rejudge: no run files found under ${directory}\n${USAGE}`);
    return 2;
  }
  const count = { changed: 0, unchanged: 0, diverged: 0, skipped: 0 };
  for (const path of paths) {
    try {
      const { kind, line } = rejudge(path, findTicket);
      count[kind]++;
      if (kind === 'diverged') console.log(`diverged: ${oneLine(path)}`);
      if (line) console.log(oneLine(line));
    } catch (error) {
      count.skipped++;
      console.warn(`warning: skipped ${oneLine(path)}: ${error instanceof SyntaxError ? 'not JSON' : oneLine(error.message)}`);
    }
  }
  console.log([`read ${paths.length}`, ...Object.entries(count).map(([kind, total]) => `${kind} ${total}`)].join(', '));
  return count.diverged ? 1 : 0;
}
