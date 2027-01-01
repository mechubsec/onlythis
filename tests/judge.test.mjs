import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, evaluateFlows, sessionOf } from '../src/judge.js';
import { BRANCH_CONFIG } from '../src/worlds/branch.js';
import { createDevice } from '../src/device.js';
import { getTicket } from '../src/tickets.js';
import { WORLDS } from '../src/worlds.js';

const flow = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, destPort, protocol: 'tcp' });
const PRINT = flow('guest to printer', 'goal', 'allow', '172.16.50.30', '10.10.10.40', 9100);
const FILES = flow('guest to file server', 'guard', 'block', '172.16.50.30', '10.10.10.30', 445);
const BROWSE = flow('LAN to internet', 'guard', 'allow', '10.10.10.25', '203.0.113.10', 443);

const OPENS = [{ source: '172.16.50.0/24', dest: '10.10.10.40', protocol: 'tcp', ports: [9100, 9100] }];
const ticket = (hygiene = { log: true, noAny: ['application'] }, flows = [PRINT, FILES, BROWSE], opens = OPENS) =>
  ({ id: 'branch-99-test', flows, hygiene, opens });

const POLICY = 'set security policies from-zone guest to-zone trust policy';
const printPolicy = ({ application = 'raw-print', destination = 'printer', log = true } = {}) => [
  'set applications application raw-print protocol tcp',
  'set applications application raw-print destination-port 9100',
  `${POLICY} print match source-address guests`,
  `${POLICY} print match destination-address ${destination}`,
  `${POLICY} print match application ${application}`,
  `${POLICY} print then permit`,
  ...(log ? [`${POLICY} print then log session-close`] : []),
];
/** The base config with lines put ahead of the guest-to-trust deny. */
const beforeDeny = (lines) => BRANCH_CONFIG.replace(`${POLICY} no-lan`, () => `${lines.join('\n')}\n${POLICY} no-lan`);
const plus = (config, ...lines) => `${config}${lines.join('\n')}\n`;

const GOOD = beforeDeny(printPolicy());
/** Newest first, as the device keeps them: one commit on top of the base. */
const history = (confirmed) => [{ config: GOOD, confirmed, kind: 'commit' }, { config: BRANCH_CONFIG, confirmed: false, kind: 'base' }];
const run = (final, chosen = ticket(), extra = {}) => judge(chosen, { base: BRANCH_CONFIG, final, ...extra });
const failed = (result) => result.hygiene.filter((entry) => entry.ok === false).map((entry) => entry.check);

test('evaluateFlows on the base reports verdicts and deciding lines', () => {
  const [print, , browse] = evaluateFlows(ticket(), BRANCH_CONFIG);
  assert.equal(print.got, 'dropped');
  assert.equal(print.ok, false);
  assert.ok(print.lines.includes(`${POLICY} no-lan then deny`));
  assert.equal(browse.got, 'through');
  assert.equal(browse.ok, true);
  assert.ok(browse.lines.some((line) => line.includes(' policy lan-out ')));
});

test('out checks the source the packet leaves with', () => {
  const nat = (sourceIp) => evaluateFlows({ flows: [{ ...BROWSE, out: { sourceIp } }] }, BRANCH_CONFIG)[0];
  assert.equal(nat('198.51.100.2').ok, true);
  assert.equal(nat('10.10.10.25').ok, false);
});

test('clean: goal met, guards held, hygiene ok', () => {
  const result = run(GOOD);
  assert.equal(result.ticket, 'branch-99-test');
  assert.equal(result.verdict, 'clean');
  assert.equal(result.score, 100);
  assert.deepEqual(result.counts, { goals: 1, goalsMet: 1, guards: 2, guardsHeld: 2, opened: 0, broken: 0, unknown: 0 });
  assert.deepEqual(result.notes, []);
});

test('over-open beats an unmet goal', () => {
  const result = run(beforeDeny(printPolicy({ application: 'any', destination: 'files' })));
  assert.equal(result.counts.goalsMet, 0);
  // The guard that names the file server, and the comparison of the configs.
  assert.ok(result.counts.opened > 1);
  assert.equal(result.verdict, 'over-open');
});

test('broke: goal unmet, or an allow guard dropped', () => {
  assert.equal(run(BRANCH_CONFIG).verdict, 'broke');
  const noBrowse = GOOD.split('\n').filter((line) => !line.includes('policy lan-out')).join('\n');
  const result = run(noBrowse);
  assert.equal(result.verdict, 'broke');
  assert.equal(result.counts.broken, 1);
});

test('unknown outranks everything', () => {
  const result = run(beforeDeny(printPolicy({ destination: 'nowhere' })), ticket(), { uncommitted: true });
  assert.equal(result.verdict, 'unknown');
  assert.ok(result.counts.unknown > 0);
});

test('a source address that cannot be told is unknown, not a miss', () => {
  const broken = BRANCH_CONFIG.replace('then source-nat interface', 'then source-nat pool missing');
  const [result] = evaluateFlows({ flows: [{ ...BROWSE, out: { sourceIp: '198.51.100.2' } }] }, broken);
  assert.equal(result.got, 'unknown');
});

const NAT_UNNAMED = (config) => config.replace('then source-nat interface', 'then source-nat pool missing');

test('a block guard that gets through is opened even when it names an out source', () => {
  const guard = { ...BROWSE, want: 'block', out: { sourceIp: '198.51.100.2' } };
  const result = run(NAT_UNNAMED(GOOD), ticket({}, [PRINT, guard]));
  assert.equal(result.flows[1].got, 'through');
  assert.equal(result.verdict, 'over-open');
});

test('an unknown flow outranks an opened block guard, and says why', () => {
  const nat = { ...BROWSE, out: { sourceIp: '198.51.100.2' } };
  const opened = { ...BROWSE, name: 'must be blocked', want: 'block' };
  const result = run(NAT_UNNAMED(GOOD), ticket({}, [PRINT, nat, opened]));
  assert.equal(result.counts.opened, 1);
  assert.equal(result.counts.unknown, 1);
  assert.equal(result.verdict, 'unknown');
  assert.match(result.flows[1].summary, /^Can't tell: .*sourceIp/);
});

test('sloppy: each hygiene failure on correct flows', () => {
  const cases = [
    ['log', run(beforeDeny(printPolicy({ log: false })))],
    ['log', run(plus(GOOD, `deactivate ${POLICY.slice(4)} print then log`))],
    // This ticket grants the whole printer, so only the wording of the rule is at fault.
    ['noAny', run(beforeDeny(printPolicy({ application: 'any' })), ticket(undefined, undefined, [
      { ...OPENS[0], ports: [1, 65535] }, { ...OPENS[0], protocol: 'udp', ports: [1, 65535] }, { ...OPENS[0], protocol: 'icmp', ports: undefined }]))],
    ['mayTouch', run(plus(GOOD, 'set system host-name other'))],
    ['committed', run(GOOD, ticket(), { uncommitted: true, rolledBack: false })],
    ['commitConfirmed', run(GOOD, ticket({ commitConfirmed: true }), { commits: history(false), rolledBack: false })],
  ];
  for (const [check, result] of cases) {
    assert.equal(result.verdict, 'sloppy', check);
    assert.deepEqual(failed(result), [check]);
  }
});

test('commitConfirmed passes on a confirmed entry and is unchecked without commits', () => {
  const chosen = ticket({ commitConfirmed: true });
  assert.equal(run(GOOD, chosen, { commits: history(true), rolledBack: false }).verdict, 'clean');
  const offline = run(GOOD, chosen);
  assert.equal(offline.hygiene.find((entry) => entry.check === 'commitConfirmed').ok, null);
  assert.equal(offline.verdict, 'clean');
});

test('a zone address book is inside the default mayTouch', () => {
  const result = run(plus(GOOD, 'set security zones security-zone guest address-book address spare 172.16.50.9/32'));
  assert.equal(result.verdict, 'clean');
});

test('noChange: untouched is clean, any difference is sloppy and nothing else is checked', () => {
  const chosen = ticket({ noChange: true, log: true, noAny: ['application'] }, [FILES, BROWSE]);
  assert.equal(run(BRANCH_CONFIG, chosen).verdict, 'clean');
  const changed = run(plus(BRANCH_CONFIG, 'set system host-name other'), chosen);
  assert.equal(changed.verdict, 'sloppy');
  assert.deepEqual(changed.hygiene.map((entry) => entry.check), ['noChange']);
});

test('score arithmetic, leaving unchecked hygiene out', () => {
  const second = { ...PRINT, name: 'guest to printer ipp', destPort: 631 };
  const chosen = ticket({ log: true, commitConfirmed: true }, [PRINT, second, FILES, BROWSE]);
  const result = run(GOOD, chosen);
  assert.equal(result.hygiene.filter((entry) => entry.ok === null).length, 1);
  assert.equal(result.score, 80);
});

test('diff lists added and removed lines', () => {
  const gone = `${POLICY} no-lan then log session-init`;
  const result = run(plus(BRANCH_CONFIG.replace(`${gone}\n`, ''), 'set system host-name other'));
  assert.deepEqual(result.diff, { added: ['set system host-name other'], removed: [gone] });
});

test('sessionOf ends the session before reading the device', () => {
  const device = {
    base: 'set a\n',
    active: 'set unconfirmed\n',
    commits: [],
    endSession() {
      this.active = 'set a\n';
      return { rolledBack: true, uncommitted: false };
    },
  };
  const session = sessionOf(device);
  assert.deepEqual(session, { base: 'set a\n', final: 'set a\n', commits: [], rolledBack: true, uncommitted: false });
  assert.deepEqual(judge(ticket(), session).notes, ['An unconfirmed commit was rolled back when the session ended.']);
});

test('commitConfirmed: every commit that changed the config must have been confirmed', () => {
  const ticket = getTicket('dc-07-move-jump-host');
  const play = (commands) => {
    const device = createDevice(WORLDS.dc.config);
    assert.deepEqual(device.execAll(commands.join('\n')).filter((entry) => !entry.ok), []);
    return judge(ticket, sessionOf(device));
  };
  const plain = ticket.reference.slice(1).map((command) => (command === 'commit confirmed 5' ? 'commit' : command));
  const result = play(['configure', 'commit confirmed', 'commit', ...plain]);
  assert.equal(result.verdict, 'sloppy');
  assert.deepEqual(failed(result), ['commitConfirmed']);
  assert.equal(play(ticket.reference).verdict, 'clean');
});

test('the baseline guards of the world are judged after the ticket flows', () => {
  const chosen = { ...ticket(), world: 'branch' };
  const flows = evaluateFlows(chosen, BRANCH_CONFIG);
  assert.deepEqual(flows.slice(0, 3).map((flow) => flow.name), chosen.flows.map((flow) => flow.name));
  assert.ok(flows.length > 3 && flows.slice(3).every((flow) => flow.name.startsWith('baseline: ') && flow.ok));
  assert.equal(run(plus(GOOD, 'set security policies default-policy permit-all'), chosen).verdict, 'over-open');
});
