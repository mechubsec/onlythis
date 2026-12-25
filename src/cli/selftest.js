import { parseArgs } from 'node:util';
import { selftest } from '../selftest.js';
import { TICKETS } from '../tickets.js';

/**
 * `onlythis selftest`
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  parseArgs({ args: argv });
  const problems = selftest();
  for (const { ticket, problem } of problems) console.log(`${ticket}: ${problem}`);
  if (problems.length) return 1;
  console.log(`${TICKETS.length} tickets, no problems`);
  return 0;
}
