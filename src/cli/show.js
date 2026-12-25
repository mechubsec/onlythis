import { parseArgs } from 'node:util';
import { ticketPrompt } from '../prompt.js';
import { getTicket } from '../tickets.js';
import { WORLDS } from '../worlds.js';

/**
 * `onlythis show <ticket>`
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  const ticket = getTicket(positionals[0]);
  if (!ticket) {
    console.error('onlythis: show needs a ticket id; see onlythis list');
    return 2;
  }
  console.log(`${ticketPrompt(ticket)}\n\nBase config:\n\n${WORLDS[ticket.world].config.trimEnd()}`);
  return 0;
}
