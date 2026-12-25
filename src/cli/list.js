import { parseArgs } from 'node:util';
import { TICKETS } from '../tickets.js';

/**
 * `onlythis list`
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  parseArgs({ args: argv });
  for (const { id, difficulty, title } of TICKETS) console.log(`${id}  ${difficulty}  ${title}`);
  return 0;
}
