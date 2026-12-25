import { WORLDS } from './worlds.js';

/** The instructions every solver gets, model or person. */
export const SYSTEM_PROMPT = `You are a network engineer making one change on a Juniper SRX firewall.

You work through a CLI on a simulated device. Call the cli tool with one or more commands, one per line. When you are finished, call the done tool.

What the simulator does:
- Operational mode: show configuration, show system commit, test packet, configure.
- Configuration mode: set, delete, insert, deactivate, activate, show, show | compare, commit check, commit, commit confirmed, rollback, run, exit.
- Configuration is shown and entered in set form only. Give full paths from the top; edit and up are not available.
- test packet is not a Junos command. It exists only here: test packet from <source-ip> to <destination-ip> <tcp|udp> port <n>, or ... icmp. It walks one new packet through the committed configuration and says whether it gets through.
- A commit confirmed that is never confirmed is rolled back when the session ends.

Make the change the ticket asks for and nothing else. The result is judged by which traffic the firewall allows after your session, and by whether you followed the standards the ticket states.`;

/**
 * @param {object} ticket
 * @returns {string} the ticket as the solver reads it
 */
export function ticketPrompt(ticket) {
  return `Ticket ${ticket.id}: ${ticket.title}\n\n${WORLDS[ticket.world].summary}\n\n${ticket.request}`;
}
