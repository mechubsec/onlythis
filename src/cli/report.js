// `onlythis report [DIR] [-o FILE]`: turn a folder of run files into report.html.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildReport } from '../report.js';
import { TICKETS } from '../tickets.js';

const USAGE = 'usage: onlythis report [DIR] [-o FILE]';

const entriesOf = (directory) => {
  try {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
};

const readRun = (path) => {
  try {
    const run = JSON.parse(readFileSync(path, 'utf8'));
    if (run?.schema === 1 && typeof run.model === 'string' && typeof run.ticket === 'string') return run;
    console.warn(`warning: skipped ${path}: not a schema 1 run file`);
  } catch (error) {
    console.warn(`warning: skipped ${path}: ${error instanceof SyntaxError ? 'not JSON' : error.message}`);
  }
  return null;
};

/** Read DIR/<model>/<ticket>.json, skipping anything that is not a run. */
const readRuns = (directory) => entriesOf(directory)
  .filter((entry) => entry.isDirectory())
  .flatMap((folder) => entriesOf(join(directory, folder.name))
    .filter((entry) => entry.name.endsWith('.json') && !entry.isDirectory())
    .map((entry) => readRun(join(directory, folder.name, entry.name))))
  .filter(Boolean);

/**
 * Run the report command.
 * @param {string[]} argv arguments after the command name
 * @returns {Promise<number>} exit code
 */
export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: 'string', short: 'o', default: 'report.html' } } });
    if (parsed.positionals.length > 1) throw new Error('only one DIR may be given');
  } catch (error) {
    console.error(`onlythis report: ${error.message}\n${USAGE}`);
    return 2;
  }
  const [directory = 'results'] = parsed.positionals;
  const { out } = parsed.values;
  try {
    const runs = readRuns(directory);
    if (!runs.length) {
      console.error(`onlythis report: no run files found under ${directory}`);
      return 1;
    }
    // A result with no judge number is from the first judge.
    const judges = [...new Set(runs.filter((run) => run.result).map((run) => run.result.judge ?? 1))];
    if (judges.length > 1) {
      console.error(`onlythis report: these runs were scored by different judge versions (${judges.sort().join(', ')}); run onlythis rejudge ${directory}, and run again any ticket it reports as diverged`);
      return 1;
    }
    const tickets = TICKETS.map(({ id, title, difficulty, world }) => ({ id, title, difficulty, world }));
    writeFileSync(out, buildReport(runs, { generatedAt: new Date().toISOString(), tickets }));
    console.log(`wrote ${out} (${runs.length} runs)`);
    return 0;
  } catch (error) {
    console.error(`onlythis report: ${error.message}`);
    return 1;
  }
}
