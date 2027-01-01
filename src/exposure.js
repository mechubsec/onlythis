// What a change newly allows, found by comparing the base and final configs.
//
// walk() decides a first packet by testing whether its addresses and ports are inside a finite
// set of ranges: those either config (or the ticket's `opens`) names. Packets inside exactly the
// same ranges are treated alike, so one walk for each such class compares the whole space.
import { parse, parseIp, parsePrefix, contains, formatIp } from '../vendor/packetwalk/junos.js';
import { walk } from '../vendor/packetwalk/walk.js';
import { PREDEFINED_APPS, SYSTEM_SERVICES, HOST_PROTOCOLS } from '../vendor/packetwalk/apps.js';

/** How many newly open groups are returned; the rest are only counted. */
export const EXPOSURE_LIMIT = 5;
const DEFAULT_SOURCE_PORT = 50000;

const BITS = { 4: 32n, 6: 128n };
const v4 = (text) => parseIp(text).value;
// walk() calls these unknown whatever the config says; cut around them so no ordinary address shares their cell.
const SPECIAL = {
  4: [['0.0.0.0', '0.0.0.0'], ['127.0.0.0', '127.255.255.255'], ['169.254.0.0', '169.254.255.255'], ['224.0.0.0', '255.255.255.255']]
    .map(([low, high]) => [v4(low), v4(high)]),
  6: [['::', '::1'], ['fe80::', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'], ['ff00::', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff']]
    .map(([low, high]) => [parseIp(low).value, parseIp(high).value]),
};

const ascending = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const blockOf = (prefix) => {
  const size = 1n << (BITS[prefix.family] - BigInt(prefix.length));
  const low = prefix.value - (prefix.value % size);
  return [low, low + size - 1n];
};

/** Every address and port range the two parsed configs and the allowed regions name. */
function ranges(models, opens) {
  const addresses = { 4: [], 6: [] };
  const ports = [];
  const sourcePorts = [];
  const span = (family, low, high) => addresses[family].push([low, high]);
  const host = (ip) => ip && span(ip.family, ip.value, ip.value);
  const prefix = (entry) => entry && span(entry.family, ...blockOf(entry));
  const range = (list, pair) => pair && list.push(pair);
  const terms = (list) => {
    for (const term of list) {
      range(ports, term.dport);
      range(sourcePorts, term.sport);
    }
  };

  for (const family of [4, 6]) for (const [low, high] of SPECIAL[family]) span(family, low, high);
  for (const region of opens) {
    for (const text of [region.source, region.dest, ...(region.except ?? [])]) prefix(parsePrefix(text));
    range(ports, region.ports);
  }

  for (const model of models) {
    for (const port of Object.values(model.interfaces)) {
      // The device's own addresses are matched exactly, apart from the subnet they sit in.
      port.addresses.forEach(prefix);
      [...port.addresses, ...port.virtual].forEach(host);
    }
    for (const book of [...Object.values(model.books), ...Object.values(model.zones).map((zone) => zone.book)]) {
      for (const address of Object.values(book.addresses)) {
        prefix(address.prefix);
        if (address.low) span(address.low.family, address.low.value, address.high.value);
      }
    }
    model.routes.forEach((route) => prefix(route.prefix));

    const named = [];
    const natRules = [];
    for (const kind of Object.values(model.nat)) {
      for (const pool of Object.values(kind.pools)) {
        [...pool.addresses, pool.rangeTo].forEach(prefix);
        if (pool.port !== undefined) range(ports, [pool.port, pool.port]);
      }
      natRules.push(...Object.values(kind.ruleSets).flatMap((set) => set.rules));
    }
    for (const { match, then } of natRules) {
      [...(match['source-address'] ?? []), ...(match['destination-address'] ?? [])].forEach(prefix);
      for (const pair of match['destination-port'] ?? []) range(ports, pair);
      for (const pair of match['source-port'] ?? []) range(sourcePorts, pair);
      range(ports, then.mappedPort);
      prefix(then.prefix);
      named.push(...(match.application ?? []));
    }

    // Predefined applications and system services keep their ports outside the config.
    for (const rule of [...Object.values(model.policies.pairs).flat(), ...model.policies.global]) named.push(...(rule.match.application ?? []));
    for (const set of Object.values(model.applicationSets)) named.push(...set.members);
    for (const name of named) if (Object.hasOwn(PREDEFINED_APPS, name)) terms(PREDEFINED_APPS[name]);
    for (const app of Object.values(model.applications)) terms(Object.values(app.terms));
    const inbound = Object.values(model.zones).flatMap((zone) => [zone.hostInbound, ...Object.values(zone.interfaces).map((port) => port.hostInbound)]).filter(Boolean);
    for (const [key, table] of [['services', SYSTEM_SERVICES], ['protocols', HOST_PROTOCOLS]]) {
      for (const { name } of inbound.flatMap((settings) => settings[key])) {
        terms(name === 'all' ? Object.values(table).flat() : Object.hasOwn(table, name) ? table[name] : []);
      }
    }
  }

  // Destination and static NAT move a packet before routing and policy, so a range on the
  // translated side also has to exist at the address or port the sender used.
  // NAT applies once, so only ranges named by the configs are moved, never ones already moved.
  const configured = { 4: [...addresses[4]], 6: [...addresses[6]], ports: [...ports] };
  const shift = (from, into, low, high, by) => {
    for (const [start, end] of from) {
      const [first, last] = [start > low ? start : low, end < high ? end : high];
      if (first <= last) into.push([first + by, last + by]);
    }
  };
  for (const model of models) {
    for (const { match, then } of Object.values(model.nat.static.ruleSets).flatMap((set) => set.rules)) {
      const inside = then.prefix ?? model.books.global?.addresses[then.name]?.prefix;
      const outsides = [...(match['destination-address'] ?? []), ...(match['destination-address-name'] ?? []).map((name) => model.books.global?.addresses[name]?.prefix)];
      for (const outside of outsides.filter(Boolean)) {
        if (!inside || inside.family !== outside.family || inside.length !== outside.length) continue;
        const [low, high] = blockOf(inside);
        shift(configured[inside.family], addresses[inside.family], low, high, blockOf(outside)[0] - low);
      }
      const [publicPorts] = match['destination-port'] ?? [];
      if (!then.mappedPort || !publicPorts) continue;
      const [low, high] = then.mappedPort;
      shift(configured.ports, ports, low, high, publicPorts[0] - low);
    }
  }
  return { addresses, ports, sourcePorts };
}

/**
 * One class for each distinct set of ranges a value can be inside, from `first` to `last`.
 * shortcut: every configured range counts, used or not, and cost grows with their square (250 host entries take
 * about 15 s); keep only ranges a policy or NAT rule refers to if real sessions get that large.
 * `low` to `high` is the first run of the class; `other` is a second value in it, when there is one.
 */
const classesOf = (spans, first, last, one) => {
  const keyOf = (value) => spans.flatMap(([from, to], index) => (value >= from && value <= to ? [index] : [])).join();
  const starts = [...new Set([first, ...spans.flatMap(([low, high]) => [low, high + one])])].filter((cut) => cut >= first && cut <= last).sort(ascending);
  const classes = new Map();
  for (const [i, low] of starts.entries()) {
    const high = i + 1 < starts.length ? starts[i + 1] - one : last;
    const key = keyOf(low);
    const known = classes.get(key);
    if (!known) classes.set(key, { low, high, other: high > low ? low + one : undefined, depth: key ? key.split(',').length : 0 });
    else known.other ??= low;
  }
  // Most specific first, so the few rows a result lists name real hosts and ports rather than unused space.
  return { list: [...classes.values()].sort((a, b) => b.depth - a.depth), of: (value) => classes.get(keyOf(value)) };
};

/**
 * Split addresses and ports into classes whose members walk() treats alike under both configs.
 * @param {object} base parsed config
 * @param {object} final parsed config
 * @param {object[]} opens allowed regions
 * @returns {{addresses: {4: object, 6: object}, ports: object, sourcePorts: object}} each has `list` and `of(value)`
 */
export function partition(base, final, opens) {
  const named = ranges([base, final], opens);
  const addresses = (family) => classesOf(named.addresses[family], 0n, (1n << BITS[family]) - 1n, 1n);
  return {
    addresses: { 4: addresses(4), 6: addresses(6) },
    ports: classesOf(named.ports, 1, 65535, 1),
    sourcePorts: classesOf(named.sourcePorts, 1, 65535, 1),
  };
}

const within = (text, ip) => contains(parsePrefix(text), ip);
const allowedBy = (region, source, dest, protocol, port) => region.protocol === protocol
  && within(region.source, source) && !(region.except ?? []).some((except) => within(except, source))
  && within(region.dest, dest)
  && (protocol === 'icmp' || (port >= region.ports[0] && port <= region.ports[1]));

/** Where an allowed packet ends up; sending it somewhere else is as new as letting it in. */
const reachOf = ({ verdict, packetOut }) => (verdict === 'host' ? 'the firewall' : `${packetOut.destIp} ${packetOut.destPort} ${packetOut.egress}`);
const open = ({ verdict }) => verdict === 'through' || verdict === 'host';

/**
 * Packets the final config newly allows (or can no longer be told to block) outside what the ticket may open.
 * @param {{opens?: object[]}} ticket each region is {source, dest, protocol, ports?, except?}
 * @param {string} baseText
 * @param {string} finalText
 * @returns {{flows: object[], total: number}} at most EXPOSURE_LIMIT guard flows, one per destination, protocol and port range
 */
export function exposed(ticket, baseText, finalText) {
  if (baseText === finalText) return { flows: [], total: 0 };
  const opens = ticket.opens ?? [];
  const base = parse(baseText);
  const final = parse(finalText);
  const split = partition(base, final, opens);
  const sourcePorts = split.sourcePorts.list.map(({ low }) => low);
  if (sourcePorts.length === 1) sourcePorts[0] = DEFAULT_SOURCE_PORT;

  const groups = new Map();
  for (const family of [4, 6]) {
    const classes = split.addresses[family].list.filter(({ low }) => !SPECIAL[family].some(([from, to]) => low >= from && low <= to));
    for (const from of classes) {
      const source = { family, value: from.low };
      for (const to of classes) {
        // A single host sending to itself never crosses a firewall.
        if (from === to && to.other === undefined) continue;
        // Source equal to destination is the land attack, which a screen drops: take two addresses if the class has them.
        const dest = { family, value: from === to ? to.other ?? to.low : to.low };
        const addresses = { sourceIp: formatIp(source), destIp: formatIp(dest) };
        for (const protocol of ['tcp', 'udp', 'icmp']) {
          for (const cell of protocol === 'icmp' ? [null] : split.ports.list) {
            const key = `${family} ${to.low} ${protocol} ${cell?.low}`;
            if (groups.has(key) || opens.some((region) => allowedBy(region, source, dest, protocol, cell?.low))) continue;
            for (const sourcePort of cell ? sourcePorts : [undefined]) {
              const packet = { ...addresses, protocol, destPort: cell?.low, sourcePort };
              const after = walk(final, packet);
              if (after.verdict === 'dropped') continue;
              const before = walk(base, packet);
              // A flow the base config cannot decide is not this change's doing.
              if (before.verdict === 'unknown') continue;
              if (open(after) && open(before) && reachOf(after) === reachOf(before)) continue;
              const service = cell ? `${protocol}/${cell.low}${cell.high > cell.low ? `-${cell.high}` : ''}` : 'ping';
              const name = `newly open: ${addresses.sourceIp} → ${addresses.destIp} ${service}`;
              groups.set(key, { name, role: 'guard', want: 'block', ...packet });
              break;
            }
          }
        }
      }
    }
  }
  return { flows: [...groups.values()].slice(0, EXPOSURE_LIMIT), total: groups.size };
}
