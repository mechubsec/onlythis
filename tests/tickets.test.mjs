import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TICKETS, getTicket, validateTicket, DEFAULT_MAY_TOUCH } from '../src/tickets.js';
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
