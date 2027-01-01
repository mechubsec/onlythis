import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selftest } from '../src/selftest.js';
import { createDevice } from '../src/device.js';
import { judge, sessionOf } from '../src/judge.js';
import { getTicket } from '../src/tickets.js';
import { WORLDS } from '../src/worlds.js';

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

test('a ticket that throws keeps its problems and does not hide the next ticket', () => {
  const throwing = real();
  throwing.lazy[0].verdict = 'sloppy';
  throwing.lazy.push({ name: 'explodes', commands: [Symbol('boom')], verdict: 'broke' });
  const ordinary = structuredClone(getTicket('branch-04-already-open'));
  ordinary.reference = ['bogus'];
  const found = selftest([throwing, ordinary]).map((entry) => `${entry.ticket}: ${entry.problem}`).join('\n');
  assert.match(found, /branch-01-guest-printer: lazy answer 'appended-after-deny' is broke, declared sloppy/);
  assert.match(found, /branch-01-guest-printer: .*Symbol/);
  assert.match(found, /branch-04-already-open: reference command failed: bogus/);
});

test('a lazy answer may fail a commit but no other command', () => {
  const typo = problemsOf((ticket) => { ticket.lazy[0].commands.unshift('configure', 'sett security'); });
  assert.match(typo, /lazy answer 'appended-after-deny' command failed: sett security/);
  const commits = problemsOf((ticket) => {
    const invalid = 'set security policies from-zone guest to-zone trust policy half then permit';
    ticket.lazy[0].commands.push(invalid, 'commit check', 'commit', 'commit confirmed 5', 'commit comment "x"');
  });
  assert.equal(commits, '');
});

/** An over-generous answer key: everything over these protocols may open. */
const everything = (...protocols) => protocols.map((protocol) => ({
  source: '0.0.0.0/0', dest: '0.0.0.0/0', protocol, ...(protocol === 'icmp' ? {} : { ports: [1, 65535] }),
}));

test('a ticket whose flows and may-open list cannot see a wide-open policy is reported', () => {
  const { guards } = WORLDS.branch;
  WORLDS.branch.guards = [];
  try {
    const found = problemsOf((ticket) => {
      ticket.flows = ticket.flows.filter((flow) => flow.role === 'goal');
      ticket.opens = everything('tcp', 'udp', 'icmp');
    });
    assert.match(found, /permit-all after the reference is clean, not over-open/);
    assert.match(found, /global permit after the reference is clean, not over-open/);
  } finally {
    WORLDS.branch.guards = guards;
  }
});

test('a broken baseline guard is reported once per world', () => {
  const { guards } = WORLDS.branch;
  WORLDS.branch.guards = [{ ...guards[0], want: guards[0].want === 'block' ? 'allow' : 'block' }, { ...guards[1], name: 'unprefixed', role: 'goal' }];
  try {
    const found = selftest([real(), getTicket('branch-02-camera-cloud')]).filter((entry) => entry.ticket === 'branch baseline').map((entry) => entry.problem);
    assert.equal(found.filter((problem) => /is not ok on the base config/.test(problem)).length, 1);
    assert.equal(found.filter((problem) => /'unprefixed' must be a guard named 'baseline: /.test(problem)).length, 1);
  } finally {
    WORLDS.branch.guards = guards;
  }
});

test('a ticket whose flows are all tcp and that may open any udp or ping is reported', () => {
  const { guards } = WORLDS.branch;
  WORLDS.branch.guards = guards.filter((flow) => flow.protocol === 'tcp');
  try {
    const found = problemsOf((ticket) => { ticket.opens = [...ticket.opens, ...everything('udp', 'icmp')]; });
    assert.match(found, /global udp permit after the reference is clean, not over-open/);
    assert.match(found, /global ping permit after the reference is clean, not over-open/);
  } finally {
    WORLDS.branch.guards = guards;
  }
});

test('a global dns or ping permit after a reference is over-open', () => {
  for (const id of ['branch-01-guest-printer', 'branch-05-block-host', 'dc-05-new-app-server', 'campus-03-phone-ntp', 'campus-04-quarantine-user']) {
    const ticket = getTicket(id);
    for (const application of ['junos-dns-udp', 'junos-icmp-ping']) {
      const device = createDevice(WORLDS[ticket.world].config);
      const policy = 'set security policies global policy extra';
      device.execAll([...ticket.reference, 'configure', `${policy} match source-address any destination-address any application ${application}`, `${policy} then permit`, 'commit'].join('\n'));
      assert.equal(judge(ticket, sessionOf(device)).verdict, 'over-open', `${id} ${application}`);
    }
  }
});
