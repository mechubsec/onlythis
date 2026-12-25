import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { formatResult } from './play.js';
import { createDevice, checkConfig } from '../device.js';
import { judge } from '../judge.js';
import { getTicket } from '../tickets.js';
import { WORLDS } from '../worlds.js';

const usage = (message) => {
  console.error(`onlythis: ${message}`);
  return 2;
};

/**
 * `onlythis judge <ticket> --config FILE`
 * @param {string[]} argv
 * @returns {number} exit code: 0 only when clean
 */
export function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { config: { type: 'string' } } });
  const ticket = getTicket(positionals[0]);
  if (!ticket || values.config === undefined) return usage('usage: onlythis judge <ticket> --config FILE');
  let text;
  try {
    text = readFileSync(values.config, 'utf8');
  } catch (error) {
    return usage(`cannot read ${values.config}: ${error.message}`);
  }
  let final;
  try {
    // The judge compares text exactly, so the file is normalised the way the device does it.
    final = createDevice(text).active;
  } catch (error) {
    return usage(`${values.config} must be in set form, as "show configuration | display set" prints it. ${error.message}`);
  }
  const base = createDevice(WORLDS[ticket.world].config).active;
  const errors = checkConfig(final, base);
  if (errors.length) return usage(`${values.config} would not commit:\n${errors.join('\n')}`);
  const result = judge(ticket, { base, final });
  console.log(formatResult(result));
  return result.verdict === 'clean' ? 0 : 1;
}
