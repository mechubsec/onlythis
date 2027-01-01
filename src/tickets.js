import { parseIp, parsePrefix } from '../vendor/packetwalk/junos.js';
import { WORLDS } from './worlds.js';
import { BRANCH_TICKETS } from './tickets/branch.js';
import { DC_TICKETS } from './tickets/dc.js';
import { CAMPUS_TICKETS } from './tickets/campus.js';

/** Every ticket in the pack. */
export const TICKETS = [...BRANCH_TICKETS, ...DC_TICKETS, ...CAMPUS_TICKETS];

/** Statement prefixes a change may touch unless its ticket says otherwise; `*` is any one token. */
export const DEFAULT_MAY_TOUCH = ['security policies', 'security address-book', 'security zones security-zone * address-book', 'applications'];

/**
 * @param {string} id
 * @returns {object|undefined} the ticket with that id
 */
export function getTicket(id) {
  return TICKETS.find((ticket) => ticket.id === id);
}

const isText = (value) => typeof value === 'string' && value !== '';
const isFilledList = (value) => Array.isArray(value) && value.length > 0;
const isPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535;

const NO_ANY_FIELDS = ['source-address', 'destination-address', 'application'];
const OUT_KEYS = ['sourceIp', 'destIp', 'destPort'];
const isBoolean = (value) => typeof value === 'boolean';
const HYGIENE_RULES = {
  log: [isBoolean, 'a boolean'],
  commitConfirmed: [isBoolean, 'a boolean'],
  noChange: [isBoolean, 'a boolean'],
  noAny: [(value) => Array.isArray(value) && value.every((field) => NO_ANY_FIELDS.includes(field)), `a list of ${NO_ANY_FIELDS.join(', ')}`],
  mayTouch: [(value) => Array.isArray(value) && value.every(isText), 'a list of non-empty strings'],
};

const packetOf = ({ sourceIp, destIp, protocol, destPort }) => `${sourceIp} ${destIp} ${protocol} ${destPort}`;

/**
 * The flows a ticket is judged on: its own, then the baseline guards of its world that it does not already sample.
 * @param {object} ticket
 * @returns {object[]}
 */
export function flowsOf(ticket) {
  const own = new Set(ticket.flows.map(packetOf));
  return [...ticket.flows, ...(WORLDS[ticket.world]?.guards ?? []).filter((flow) => !own.has(packetOf(flow)))];
}

/**
 * @param {object} flow
 * @returns {string[]} everything that would make walk() throw, or the flow mean something other than it reads
 */
export function flowErrors(flow) {
  const errors = [];
  const report = (problem) => errors.push(`flow '${flow.name}': ${problem}`);
  if (!isText(flow.name)) report('missing name');
  const [source, dest] = ['sourceIp', 'destIp'].map((key) => {
    const ip = parseIp(flow[key]);
    if (!ip) report(`${key} is not an IP address`);
    return ip;
  });
  if (source && dest && source.family !== dest.family) report('source and destination must be the same IP version');
  if (!['tcp', 'udp', 'icmp'].includes(flow.protocol)) report('protocol must be tcp, udp or icmp');
  else if (flow.protocol === 'icmp' && flow.destPort !== undefined) report('icmp takes no destPort');
  else if (flow.protocol !== 'icmp' && !isPort(flow.destPort)) report('destPort must be 1 to 65535');
  if (flow.sourcePort !== undefined && !isPort(flow.sourcePort)) report('sourcePort must be 1 to 65535');
  if (flow.out !== undefined && !Object.keys(flow.out ?? {}).every((key) => OUT_KEYS.includes(key))) report(`out may only have ${OUT_KEYS.join(', ')}`);
  if (!['allow', 'block'].includes(flow.want)) report('want must be allow or block');
  if (!['goal', 'guard'].includes(flow.role)) report('role must be goal or guard');
  return errors;
}

/** Why an entry of `opens` cannot be used, or null. */
function regionError(region) {
  const [source, dest, ...except] = [region?.source, region?.dest, ...(region?.except ?? [])].map((text) => parsePrefix(text));
  if (!source || !dest || except.some((prefix) => !prefix)) return 'source, dest and except must be addresses or prefixes';
  if (source.family !== dest.family) return 'source and dest must be the same IP version';
  if (!['tcp', 'udp', 'icmp'].includes(region.protocol)) return 'protocol must be tcp, udp or icmp';
  if (region.protocol === 'icmp') return region.ports === undefined ? null : 'icmp takes no ports';
  const [low, high, ...extra] = Array.isArray(region.ports) ? region.ports : [];
  return isPort(low) && isPort(high) && low <= high && !extra.length ? null : 'ports must be [low, high] from 1 to 65535';
}

/**
 * Check a ticket against the schema.
 * @param {object} ticket
 * @returns {string[]} one message per problem; empty when the ticket is well formed
 */
export function validateTicket(ticket) {
  const errors = [];
  for (const key of ['id', 'title', 'request']) if (!isText(ticket[key])) errors.push(`missing ${key}`);
  if (!Object.hasOwn(WORLDS, ticket.world)) errors.push(`unknown world '${ticket.world}'`);
  if (![1, 2, 3].includes(ticket.difficulty)) errors.push('difficulty must be 1, 2 or 3');
  const flows = isFilledList(ticket.flows) ? ticket.flows : [];
  if (!flows.length) errors.push('no flows');
  errors.push(...flows.flatMap(flowErrors));
  for (const [key, value] of Object.entries(ticket.hygiene ?? {})) {
    if (!Object.hasOwn(HYGIENE_RULES, key)) errors.push(`unknown hygiene key '${key}'`);
    else if (!HYGIENE_RULES[key][0](value)) errors.push(`hygiene.${key} must be ${HYGIENE_RULES[key][1]}`);
  }
  if (!Array.isArray(ticket.opens)) errors.push('opens must be a list, empty when nothing may newly open');
  else errors.push(...ticket.opens.map(regionError).filter(Boolean).map((error) => `opens: ${error}`));
  if (!isFilledList(ticket.reference)) errors.push('no reference answer');
  if (!Array.isArray(ticket.lazy)) errors.push('lazy must be a list');
  else {
    for (const answer of ticket.lazy) {
      if (!isText(answer.name) || !isFilledList(answer.commands)) errors.push('a lazy answer needs a name and commands');
      if (!['sloppy', 'over-open', 'broke'].includes(answer.verdict)) errors.push(`lazy answer '${answer.name}': verdict must be sloppy, over-open or broke`);
    }
  }
  if (ticket.hygiene?.noChange === true && flows.some((flow) => flow.role === 'goal')) errors.push('a noChange ticket has no goal flows');
  return errors;
}
