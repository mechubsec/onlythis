import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { createDevice } from '../device.js';
import { judge, sessionOf } from '../judge.js';
import { ticketPrompt } from '../prompt.js';
import { getTicket } from '../tickets.js';
import { WORLDS } from '../worlds.js';

const HYGIENE_MARKS = { true: 'ok', false: 'FAIL', null: 'not checked' };

/**
 * @param {object} result a judge result
 * @returns {string} the result as plain text
 */
export function formatResult({ verdict, score, flows, hygiene, diff, notes }) {
  const baseline = flows.filter((flow) => flow.name.startsWith('baseline: '));
  const held = baseline.filter((flow) => flow.ok).length;
  const listed = flows.filter((flow) => !flow.ok || !flow.name.startsWith('baseline: '));
  const changes = [...diff.removed.map((line) => `- ${line}`), ...diff.added.map((line) => `+ ${line}`)];
  return [
    `Verdict: ${verdict}`,
    `Score: ${score}`,
    '',
    'Flows:',
    ...listed.map((flow) => `  ${(flow.ok ? 'ok' : 'FAIL').padEnd(6)}${flow.name} (${flow.role}, want ${flow.want}, got ${flow.got})`),
    ...(baseline.length ? [`  ${held === baseline.length ? 'all ' : ''}${held} baseline guards held`] : []),
    '',
    'Hygiene:',
    ...hygiene.map((entry) => `  ${HYGIENE_MARKS[entry.ok]}  ${entry.check}: ${entry.detail}`),
    ...notes.map((note) => `note: ${note}`),
    '',
    'Diff:',
    ...(changes.length ? changes : ['  (no change)']),
  ].join('\n');
}

/** Feed stdin to the device until `done` or end of input. */
function terminal(device) {
  return new Promise((resolve) => {
    const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    let finished = false;
    const prompt = () => {
      reader.setPrompt(device.prompt);
      reader.prompt();
    };
    reader.on('line', (line) => {
      // Lines already buffered still arrive after close().
      if (finished) return;
      if (line.trim() === 'done') {
        finished = true;
        reader.close();
        return;
      }
      const { output } = device.exec(line);
      if (output) console.log(output);
      prompt();
    });
    reader.on('close', resolve);
    prompt();
  });
}

/**
 * `onlythis play <ticket>`
 * @param {string[]} argv
 * @returns {Promise<number>} exit code
 */
export async function main(argv) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  const ticket = getTicket(positionals[0]);
  if (!ticket) {
    console.error('onlythis: play needs a ticket id; see onlythis list');
    return 2;
  }
  console.log(`${ticketPrompt(ticket)}\n\nType done when you are finished.\n`);
  const device = createDevice(WORLDS[ticket.world].config);
  await terminal(device);
  console.log(`\n${formatResult(judge(ticket, sessionOf(device)))}`);
  return 0;
}
