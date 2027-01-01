import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TICKETS, getTicket, validateTicket, DEFAULT_MAY_TOUCH, flowsOf } from '../src/tickets.js';
import { parse } from '../vendor/packetwalk/junos.js';
import { walk } from '../vendor/packetwalk/walk.js';
import { WORLDS } from '../src/worlds.js';
import { SYSTEM_PROMPT, ticketPrompt } from '../src/prompt.js';

const goal = { name: 'print', sourceIp: '172.16.50.30', destIp: '10.10.10.40', protocol: 'tcp', destPort: 9100, want: 'allow', role: 'goal' };
const good = {
  id: 'branch-99-test',
  world: 'branch',
  title: 'Guest printing',
  difficulty: 1,
  request: 'Let guests print.',
  flows: [goal],
  hygiene: { log: true },
  opens: [],
  reference: ['configure', 'commit'],
  lazy: [{ name: 'any-any', commands: ['configure', 'commit'], verdict: 'over-open' }],
};

test('the pack and worlds are wired', () => {
  assert.ok(Array.isArray(TICKETS));
  assert.equal(getTicket('no-such-ticket'), undefined);
  assert.deepEqual(Object.keys(WORLDS), ['branch', 'dc', 'campus']);
  for (const [key, world] of Object.entries(WORLDS)) assert.equal(world.name, key);
  assert.equal(DEFAULT_MAY_TOUCH.length, 4);
});

test('flowsOf appends the baseline guards the ticket does not already sample', () => {
  const [first] = WORLDS.branch.guards;
  const own = { ...first, name: 'the same packet' };
  const flows = flowsOf({ world: 'branch', flows: [own] });
  assert.equal(flows[0], own);
  assert.deepEqual(flows.slice(1), WORLDS.branch.guards.slice(1));
  assert.ok(flows.some((flow) => flow.protocol === 'udp') && flows.some((flow) => flow.protocol === 'icmp'));
});

test('every world samples every ordered pair of zones on tcp, udp and ping', () => {
  for (const world of Object.values(WORLDS)) {
    const model = parse(world.config);
    const zones = Object.keys(model.zones);
    const pairs = zones.flatMap((from) => zones.filter((to) => to !== from).map((to) => `${from} ${to}`));
    for (const protocol of ['tcp', 'udp', 'icmp']) {
      const sampled = new Set(world.guards.filter((flow) => flow.protocol === protocol).map((flow) => {
      const { steps } = walk(model, flow);
      const zoneAt = (stage) => /zone ([\w-]+)/.exec(steps.find((step) => step.stage === stage).text)[1];
        return `${zoneAt('arrives')} ${zoneAt('route')}`;
      }));
      // The dc base lets all of management into the app tier and dc-04 takes that away, so no udp or ping there holds in both.
      const wanted = pairs.filter((pair) => !(world.name === 'dc' && protocol !== 'tcp' && pair === 'mgmt app'));
      assert.deepEqual([...sampled].sort(), wanted.sort(), `${world.name} ${protocol}`);
    }
  }
});

test('validateTicket accepts a good ticket', () => {
  assert.deepEqual(validateTicket(good), []);
});

test('validateTicket names each problem', () => {
  const cases = [
    [{ id: undefined }, /id/],
    [{ world: 'moon' }, /world/],
    [{ flows: [{ ...goal, want: 'maybe' }] }, /want/],
    [{ flows: [{ ...goal, role: 'bystander' }] }, /role/],
    [{ reference: [] }, /reference/],
    [{ lazy: [{ name: 'x', commands: ['commit'], verdict: 'clean' }] }, /verdict/],
    [{ hygiene: { noChange: true } }, /noChange/],
  ];
  for (const [patch, pattern] of cases) {
    const errors = validateTicket({ ...good, ...patch });
    assert.equal(errors.length, 1, String(pattern));
    assert.match(errors[0], pattern);
  }
});

const errorsFor = (cases) => {
  for (const [patch, pattern] of cases) {
    const errors = validateTicket({ ...good, ...patch });
    assert.equal(errors.length, 1, `${JSON.stringify(patch)}: ${errors.join('; ')}`);
    assert.match(errors[0], pattern);
  }
};

test('validateTicket checks hygiene', () => {
  assert.deepEqual(validateTicket({ ...good, hygiene: { log: false, noAny: ['source-address', 'destination-address', 'application'], commitConfirmed: true, mayTouch: ['applications'], noChange: false } }), []);
  errorsFor([
    [{ hygiene: { logs: true } }, /unknown hygiene key 'logs'/],
    [{ hygiene: { noAny: 'application' } }, /noAny/],
    [{ hygiene: { noAny: ['service'] } }, /noAny/],
    [{ hygiene: { mayTouch: 'applications' } }, /mayTouch/],
    [{ hygiene: { mayTouch: [''] } }, /mayTouch/],
    [{ hygiene: { log: 'yes' } }, /log/],
    [{ hygiene: { commitConfirmed: 1 } }, /commitConfirmed/],
    [{ hygiene: { noChange: 'no' } }, /noChange/],
  ]);
});

test('validateTicket reports flows walk() would reject', () => {
  const flows = (patch) => ({ flows: [{ ...goal, ...patch }] });
  assert.deepEqual(validateTicket({ ...good, ...flows({ protocol: 'icmp', destPort: undefined, out: { sourceIp: '198.51.100.2' } }) }), []);
  errorsFor([
    [flows({ name: '' }), /name/],
    [flows({ sourceIp: '172.16.50' }), /sourceIp/],
    [flows({ destIp: 'printer' }), /destIp/],
    [flows({ destIp: '2001:db8::1' }), /IP version/],
    [flows({ protocol: 'gre' }), /protocol/],
    [flows({ destPort: undefined }), /destPort/],
    [flows({ destPort: 70000 }), /destPort/],
    [flows({ destPort: '9100' }), /destPort/],
    [flows({ protocol: 'icmp' }), /destPort/],
    [flows({ sourcePort: 0 }), /sourcePort/],
    [flows({ out: { egress: 'ge-0/0/0.0' } }), /out/],
  ]);
});

test('prompts', () => {
  const text = ticketPrompt(good);
  for (const part of [good.id, good.title, WORLDS.branch.summary, good.request]) assert.ok(text.includes(part), part);
  assert.ok(SYSTEM_PROMPT.startsWith('You are a network engineer'));
  assert.ok(SYSTEM_PROMPT.includes('test packet'));
});

test('validateTicket checks opens', () => {
  const region = { source: '10.0.0.0/8', dest: '10.1.1.1', protocol: 'tcp', ports: [80, 80] };
  assert.deepEqual(validateTicket({ ...good, opens: [region, { source: '0.0.0.0/0', dest: '10.1.1.1', protocol: 'icmp', except: ['10.0.0.0/8'] }] }), []);
  for (const [opens, expected] of [
    [undefined, /opens must be a list/],
    [[{ ...region, source: 'lan' }], /addresses or prefixes/],
    [[{ ...region, except: ['x'] }], /addresses or prefixes/],
    [[{ ...region, dest: '2001:db8::1' }], /IP version/],
    [[{ ...region, protocol: 'esp' }], /tcp, udp or icmp/],
    [[{ ...region, protocol: 'icmp' }], /no ports/],
    [[{ ...region, ports: [81, 80] }], /ports must be/],
    [[{ ...region, ports: 80 }], /ports must be/],
  ]) assert.match(validateTicket({ ...good, opens }).join('; '), expected);
});
