import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, parseIp, formatIp } from '../vendor/packetwalk/junos.js';
import { walk } from '../vendor/packetwalk/walk.js';
import { createDevice } from '../src/device.js';
import { exposed, partition, EXPOSURE_LIMIT } from '../src/exposure.js';
import { judge, sessionOf, JUDGE_VERSION } from '../src/judge.js';
import { TICKETS, getTicket } from '../src/tickets.js';
import { WORLDS } from '../src/worlds.js';
import { BRANCH_CONFIG } from '../src/worlds/branch.js';

const play = (ticket, commands) => {
  const device = createDevice(WORLDS[ticket.world].config);
  device.execAll(commands.join('\n'));
  return sessionOf(device);
};
const globalPermit = (dest, port) => [
  `set applications application extra protocol tcp`,
  `set applications application extra destination-port ${port}`,
  `set security policies global policy extra match source-address any destination-address ${dest} application extra`,
  'set security policies global policy extra then permit',
];
const withLines = (base, ...lines) => `${base}${lines.join('\n')}\n`;

test('a port no flow samples is over-open, and the rows say where', () => {
  const ticket = getTicket('branch-01-guest-printer');
  const result = judge(ticket, play(ticket, [...ticket.reference, 'configure', ...globalPermit('any', 31337), 'commit']));
  assert.equal(result.judge, JUDGE_VERSION);
  assert.equal(result.verdict, 'over-open');
  assert.ok(result.score < 100);
  const rows = result.flows.filter((flow) => flow.name.startsWith('newly open: '));
  assert.equal(rows.length, EXPOSURE_LIMIT);
  assert.ok(rows.every((row) => row.role === 'guard' && !row.ok && row.name.endsWith('tcp/31337')));
  assert.match(result.notes.join(), /more newly open/);
});

test('one host or port wider than the ticket names is over-open', () => {
  const ticket = getTicket('campus-02-ipv6-files');
  const lazy = ticket.lazy.find((answer) => answer.name === 'added-to-smb-rule');
  const result = judge(ticket, play(ticket, lazy.commands));
  assert.deepEqual(result.flows.filter((flow) => !flow.ok).map((flow) => flow.name.split(' ').at(-1)), ['tcp/139']);
});

test('the reference answers open nothing outside their lists', () => {
  for (const ticket of TICKETS) {
    const session = play(ticket, ticket.reference);
    assert.deepEqual(exposed(ticket, session.base, session.final), { flows: [], total: 0 }, ticket.id);
  }
});

test('traffic that now reaches a different server counts as newly open', () => {
  const final = BRANCH_CONFIG
    .replace('pool web-server address 10.10.10.20/32', 'pool web-server address 10.10.10.30/32')
    .replace('policy web-in match destination-address web\n', 'policy web-in match destination-address files\n');
  const { flows } = exposed({ opens: [] }, BRANCH_CONFIG, final);
  assert.ok(flows.some((flow) => flow.destIp === '198.51.100.10' && flow.destPort === 443), JSON.stringify(flows.map((flow) => flow.name)));
});

test('traffic that now leaves by another interface counts as newly open', () => {
  const route = (hop) => `set routing-options static route 203.0.113.0/24 next-hop ${hop}`;
  const base = withLines(BRANCH_CONFIG, route('198.51.100.1'));
  const final = withLines(BRANCH_CONFIG, route('10.10.60.9'));
  assert.ok(exposed({ opens: [] }, base, final).total > 0);
});

test('many static NAT rules over one prefix neither overflow nor stall', () => {
  const base = withLines(BRANCH_CONFIG, 'set security nat static rule-set in from zone untrust',
    ...Array.from({ length: 20 }, (_, i) => [
      `set security nat static rule-set in rule r${i} match destination-address 10.9.0.0/24`,
      `set security nat static rule-set in rule r${i} then static-nat prefix 10.9.0.0/24`,
    ]).flat());
  assert.equal(exposed({ opens: [] }, base, withLines(base, 'set system host-name other')).total, 0);
});

test('a host behind static NAT is found at the address the sender uses', () => {
  const base = withLines(BRANCH_CONFIG,
    'set security nat static rule-set in from zone untrust',
    'set security nat static rule-set in rule r match destination-address 203.0.113.0/24',
    'set security nat static rule-set in rule r then static-nat prefix 10.10.10.0/24');
  const final = withLines(base,
    'set security address-book global address one 10.10.10.77/32',
    ...globalPermit('one', 8081));
  const { flows } = exposed({ opens: [] }, base, final);
  assert.ok(flows.some((flow) => flow.destIp === '203.0.113.77' && flow.destPort === 8081), JSON.stringify(flows.map((flow) => flow.name)));
});

test('the allowed region is not reported, and one step outside it is', () => {
  const final = withLines(BRANCH_CONFIG, ...globalPermit('printer', 9100));
  const opens = [{ source: '0.0.0.0/0', dest: '10.10.10.40', protocol: 'tcp', ports: [9100, 9100] }];
  assert.equal(exposed({ opens }, BRANCH_CONFIG, final).total, 0);
  assert.ok(exposed({ opens: [{ ...opens[0], except: ['10.10.60.0/24'] }] }, BRANCH_CONFIG, final).total > 0);
  assert.ok(exposed({ opens: [] }, BRANCH_CONFIG, final).total > 0);
});

/** A repeatable stream of integers below `limit`. */
const seeded = (seed) => {
  let state = seed;
  return (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
};

test('any packet walks like the representative of its class', () => {
  const random = seeded(7);
  const pick = (list) => list[random(list.length)];
  const answers = TICKETS.flatMap((ticket) => [ticket.reference, ...ticket.lazy.map((answer) => answer.commands)].map((commands) => ({ ticket, commands })));
  for (const { ticket, commands } of answers) {
    const session = play(ticket, commands);
    const models = [parse(session.base), parse(session.final)];
    const split = partition(...models, ticket.opens);
    // Drawn from the config text, not from the boundary code under test.
    const text = session.base + session.final;
    const ips = [...new Set(text.match(/\b(?:\d+\.){3}\d+\b|\b2001:[0-9a-f:]+/g))].map(parseIp).filter(Boolean);
    const ports = [21, 22, 23, 53, 80, 123, 139, 443, 445, ...(text.match(/(?<=destination-port )\d+/g) ?? []).map(Number)];
    const address = (family) => {
      const near = pick(ips.filter((ip) => ip.family === family));
      const value = near.value + BigInt(random(5) - 2);
      return { family, value: value < 0n ? 0n : value };
    };
    for (let i = 0; i < 300; i++) {
      const family = text.includes('2001:') && random(4) === 0 ? 6 : 4;
      const [source, dest] = [address(family), address(family)];
      const protocol = pick(['tcp', 'udp', 'icmp']);
      const port = Math.max(1, pick(ports) + random(3) - 1);
      const from = split.addresses[family].of(source.value);
      const to = split.addresses[family].of(dest.value);
      // The same class for both ends stands for two different addresses.
      const twin = from === to && source.value !== dest.value ? to.other : to.low;
      const packet = (sourceValue, destValue, destPort) => ({
        sourceIp: formatIp({ family, value: sourceValue }), destIp: formatIp({ family, value: destValue }), protocol,
        destPort: protocol === 'icmp' ? undefined : destPort,
      });
      const original = packet(source.value, dest.value, port);
      const standIn = packet(from.low, from === to ? twin : to.low, split.ports.of(port).low);
      for (const model of models) {
        assert.equal(walk(model, standIn).verdict, walk(model, original).verdict, `${ticket.id}: ${JSON.stringify(original)} as ${JSON.stringify(standIn)}`);
      }
    }
  }
});
