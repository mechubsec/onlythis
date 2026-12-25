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

/** Appends to `problems` as it goes, so an exception does not lose what was already found. */
function inspect(ticket, problems) {
  const invalid = validateTicket(ticket);
  if (invalid.length) {
    problems.push(...invalid);
    return;
  }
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
    const { failures, result } = replay(ticket, answer.commands);
    // A commit that fails is a legitimate lazy outcome; any other failure is a typo in the answer.
    problems.push(...failures.filter(({ command }) => !/^commit(\s|$)/.test(command))
      .map(({ command, output }) => `lazy answer '${answer.name}' command failed: ${command}: ${output}`));
    if (result.verdict !== answer.verdict) problems.push(`lazy answer '${answer.name}' is ${result.verdict}, declared ${answer.verdict}`);
  }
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
    const problems = seen.has(id) ? ['duplicate id'] : [];
    seen.add(id);
    try {
      inspect(ticket, problems);
    } catch (error) {
      problems.push(error.message);
    }
    return problems.map((problem) => ({ ticket: id, problem }));
  });
}
