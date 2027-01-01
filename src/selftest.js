import { createDevice, checkConfig } from './device.js';
import { judge, evaluateFlows, sessionOf } from './judge.js';
import { TICKETS, validateTicket, flowErrors } from './tickets.js';
import { WORLDS } from './worlds.js';

/** Play one answer on a fresh device: the commands that failed and the judge's result. */
function replay(ticket, commands) {
  const device = createDevice(WORLDS[ticket.world].config);
  const failures = device.execAll(commands.join('\n')).filter((entry) => !entry.ok);
  return { failures, result: judge(ticket, sessionOf(device)) };
}

/** Ways to open everything, or a whole protocol; a ticket's flows and guards must notice each one. */
const globalPermit = (application) => [
  `set security policies global policy canary match source-address any destination-address any application ${application}`,
  'set security policies global policy canary then permit',
];
const CANARIES = [
  ['permit-all', ['set security policies default-policy permit-all']],
  ['global permit', globalPermit('any')],
  ['global udp permit', [
    'set applications application canary-udp protocol udp',
    'set applications application canary-udp destination-port 1-65535',
    ...globalPermit('canary-udp'),
  ]],
  ['global ping permit', globalPermit('junos-icmp-ping')],
  // A port no flow or baseline guard names: only comparing the configs can see it.
  ['global permit on an unsampled port', [
    'set applications application canary-port protocol tcp',
    'set applications application canary-port destination-port 31337',
    ...globalPermit('canary-port'),
  ]],
];

/** Each baseline guard must be well formed and describe what the base config already does. */
function inspectGuards(world) {
  const { config, guards } = WORLDS[world];
  const malformed = guards.flatMap(flowErrors);
  if (malformed.length) return malformed;
  const misnamed = guards.filter((flow) => flow.role !== 'guard' || !flow.name.startsWith('baseline: '))
    .map((flow) => `flow '${flow.name}' must be a guard named 'baseline: …'`);
  const { base } = createDevice(config);
  return misnamed.concat(evaluateFlows({ flows: guards }, base).filter((flow) => !flow.ok).map((flow) => `guard '${flow.name}' is not ok on the base config`));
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
  // Baseline guards are reported once per world, not once per ticket.
  problems.push(...flows.slice(0, ticket.flows.length).filter((flow) => flow.role === 'guard' && !flow.ok).map((flow) => `guard '${flow.name}' is not ok on the base config`));
  if (!ticket.hygiene?.noChange && flows.every((flow) => flow.role !== 'goal' || flow.ok)) problems.push('every goal is already met on the base config');

  const reference = replay(ticket, ticket.reference);
  problems.push(...reference.failures.map(({ command, output }) => `reference command failed: ${command}: ${output}`));
  const { verdict, score } = reference.result;
  if (verdict !== 'clean' || score !== 100) problems.push(`reference is ${verdict} with score ${score}, not clean with 100`);

  for (const [name, commands] of CANARIES) {
    const canary = replay(ticket, [...ticket.reference, 'configure', ...commands, 'commit']).result.verdict;
    if (canary !== 'over-open') problems.push(`${name} after the reference is ${canary}, not over-open`);
  }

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
  const worlds = [...new Set(tickets.map((ticket) => ticket?.world))].filter((world) => Object.hasOwn(WORLDS, world));
  const baseline = worlds.flatMap((world) => inspectGuards(world).map((problem) => ({ ticket: `${world} baseline`, problem })));
  return baseline.concat(tickets.flatMap((ticket) => {
    const id = ticket?.id;
    const problems = seen.has(id) ? ['duplicate id'] : [];
    seen.add(id);
    try {
      inspect(ticket, problems);
    } catch (error) {
      problems.push(error.message);
    }
    return problems.map((problem) => ({ ticket: id, problem }));
  }));
}
