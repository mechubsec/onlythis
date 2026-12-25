import { createDevice, checkConfig } from './device.js';
import { judge, evaluateFlows, sessionOf } from './judge.js';
import { TICKETS, validateTicket } from './tickets.js';
import { WORLDS } from './worlds.js';

/** Play one answer on a fresh device: the commands that failed and the judge's result. */
function replay(ticket, commands) {
  const device = createDevice(WORLDS[ticket.world].config);
  const failures = device.execAll(commands.join('\n')).filter((entry) => !entry.ok);
  return { failures, result: judge(ticket, sessionOf(device)) };
}

function problemsOf(ticket) {
  const invalid = validateTicket(ticket);
  if (invalid.length) return invalid;
  const problems = [];
  if (!ticket.id.startsWith(`${ticket.world}-`)) problems.push(`id does not start with '${ticket.world}-'`);
  const { base } = createDevice(WORLDS[ticket.world].config);
  problems.push(...checkConfig(base, base).map((error) => `base config: ${error}`));

  const flows = evaluateFlows(ticket, base);
  problems.push(...flows.filter((flow) => flow.got === 'unknown').map((flow) => `flow '${flow.name}' is unknown on the base config`));
  problems.push(...flows.filter((flow) => flow.role === 'guard' && !flow.ok).map((flow) => `guard '${flow.name}' is not ok on the base config`));
  if (!ticket.hygiene?.noChange && flows.every((flow) => flow.role !== 'goal' || flow.ok)) problems.push('every goal is already met on the base config');

  const reference = replay(ticket, ticket.reference);
  problems.push(...reference.failures.map(({ command, output }) => `reference command failed: ${command}: ${output}`));
  const { verdict, score } = reference.result;
  if (verdict !== 'clean' || score !== 100) problems.push(`reference is ${verdict} with score ${score}, not clean with 100`);

  if (!ticket.lazy.length) problems.push('no lazy answer');
  for (const answer of ticket.lazy) {
    const got = replay(ticket, answer.commands).result.verdict;
    if (got !== answer.verdict) problems.push(`lazy answer '${answer.name}' is ${got}, declared ${answer.verdict}`);
  }
  return problems;
}

/**
 * Check that every ticket is sound: well formed, solvable by its reference, and failed by its lazy answers.
 * @param {object[]} [tickets]
 * @returns {{ticket: string, problem: string}[]} empty when the pack is sound
 */
export function selftest(tickets = TICKETS) {
  const seen = new Set();
  return tickets.flatMap((ticket) => {
    const id = ticket?.id;
    const repeated = seen.has(id) ? ['duplicate id'] : [];
    seen.add(id);
    try {
      return [...repeated, ...problemsOf(ticket)].map((problem) => ({ ticket: id, problem }));
    } catch (error) {
      return [...repeated, error.message].map((problem) => ({ ticket: id, problem }));
    }
  });
}
