import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selftest } from '../src/selftest.js';
import { getTicket } from '../src/tickets.js';

const real = () => structuredClone(getTicket('branch-01-guest-printer'));
const problemsOf = (change) => {
  const ticket = real();
  change(ticket);
  return selftest([ticket]).map((entry) => `${entry.ticket}: ${entry.problem}`).join('\n');
};

test('the real pack is sound', () => {
  assert.deepEqual(selftest(), []);
});

test('a reference that does not score 100 is reported', () => {
  const found = problemsOf((ticket) => { ticket.reference = ticket.lazy.find((answer) => answer.name === 'no-log').commands; });
  assert.match(found, /^branch-01-guest-printer: reference is sloppy with score \d+/m);
});

test('a lazy answer with another verdict than declared is reported', () => {
  const found = problemsOf((ticket) => { ticket.lazy[0].verdict = 'sloppy'; });
  assert.match(found, /lazy answer 'appended-after-deny' is broke, declared sloppy/);
});

test('a guard that is not ok on the base config is reported', () => {
  const found = problemsOf((ticket) => { ticket.flows.find((flow) => flow.role === 'guard' && flow.want === 'block').want = 'allow'; });
  assert.match(found, /guard '.*' is not ok on the base config/);
});

test('goals that are all met on the base are reported', () => {
  const found = problemsOf((ticket) => {
    ticket.flows = ticket.flows.filter((flow) => flow.role === 'guard');
    ticket.flows.find((flow) => flow.want === 'allow').role = 'goal';
  });
  assert.match(found, /every goal is already met on the base config/);
});

test('a reference command that fails is reported', () => {
  const found = problemsOf((ticket) => { ticket.reference = ['bogus', ...ticket.reference]; });
  assert.match(found, /reference command failed: bogus/);
});

test('a flow the engine cannot judge on the base is reported', () => {
  const found = problemsOf((ticket) => { ticket.flows.at(-1).sourceIp = '192.0.2.77'; ticket.flows.at(-1).ingress = 'ge-9/9/9.0'; });
  assert.match(found, /is unknown on the base config/);
});

test('schema errors, duplicate ids, wrong prefixes and missing lazy answers are reported', () => {
  assert.match(problemsOf((ticket) => { ticket.difficulty = 9; }), /difficulty must be/);
  assert.match(problemsOf((ticket) => { ticket.id = 'dc-01-x'; }), /id does not start with 'branch-'/);
  assert.match(problemsOf((ticket) => { ticket.lazy = []; }), /no lazy answer/);
  assert.match(selftest([real(), real()])[0].problem, /duplicate id/);
});

test('an exception becomes a reported problem instead of a throw', () => {
  assert.match(problemsOf((ticket) => { ticket.flows = [null]; }), /^branch-01-guest-printer: .*null/);
});
