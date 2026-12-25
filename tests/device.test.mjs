import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDevice, checkConfig } from '../src/device.js';
import { BRANCH_CONFIG } from '../src/worlds/branch.js';

const NO_LAN = 'set security policies from-zone guest to-zone trust policy no-lan';
const PRINT = 'set security policies from-zone guest to-zone trust policy print';

/** A device already in configuration mode. */
function configuring() {
  const device = createDevice(BRANCH_CONFIG);
  device.exec('configure');
  return device;
}

/** Run lines that must all succeed. */
function run(device, ...commands) {
  for (const command of commands) {
    const result = device.exec(command);
    assert.ok(result.ok, `${command}: ${result.output}`);
  }
}

const linesOf = (text) => text.split('\n').filter(Boolean);
const indexOfLast = (lines, prefix) => lines.findLastIndex((line) => line.startsWith(prefix));

test('starts operational with a normalised base', () => {
  const device = createDevice('# comment\n\n  set   system  host-name   x \nset interfaces ge-0/0/0 description "a  b"\n');
  assert.equal(device.mode, 'operational');
  assert.equal(device.prompt, 'admin@fw> ');
  assert.equal(device.base, 'set system host-name x\nset interfaces ge-0/0/0 description "a  b"\n');
  assert.equal(device.active, device.base);
  assert.equal(device.candidate, device.base);
  assert.throws(() => createDevice('delete x'));
  assert.equal(createDevice(BRANCH_CONFIG).base, BRANCH_CONFIG);
  assert.deepEqual(checkConfig(BRANCH_CONFIG, BRANCH_CONFIG), []);
});

test('set needs configuration mode', () => {
  const device = createDevice(BRANCH_CONFIG);
  const refused = device.exec('set system host-name x');
  assert.equal(refused.ok, false);
  assert.equal(refused.output, "error: 'set' is a configuration-mode command. Enter configuration mode first: configure");
  assert.equal(device.exec('configure').output, 'Entering configuration mode');
  assert.equal(device.prompt, 'admin@fw# ');
  run(device, 'set system host-name x');
  assert.match(device.candidate, /set system host-name x\n/);
});

test('new lines land beside their closest relatives', () => {
  const device = configuring();
  run(device, `${PRINT} match source-address guests`);
  let lines = linesOf(device.candidate);
  assert.equal(lines.indexOf(`${PRINT} match source-address guests`), indexOfLast(lines.filter((line) => !line.startsWith(PRINT)), NO_LAN) + 1);
  run(device, `${NO_LAN} match source-address guests`);
  lines = linesOf(device.candidate);
  assert.equal(lines.indexOf(`${NO_LAN} match source-address guests`), lines.indexOf(`${NO_LAN} match source-address any`) + 1);
});

test('a bracket list stores one line per value', () => {
  const device = configuring();
  run(device, `${PRINT} match application [ junos-http junos-https ]`);
  assert.ok(device.candidate.includes(`${PRINT} match application junos-http\n${PRINT} match application junos-https\n`));
});

test('one policy match statement splits into one line per criterion', () => {
  const device = configuring();
  run(device, `${PRINT} match source-address guests destination-address printer application junos-http`);
  assert.ok(device.candidate.includes(`${PRINT} match source-address guests\n${PRINT} match destination-address printer\n${PRINT} match application junos-http\n`));
});

test('an application statement splits into one line per field', () => {
  const device = configuring();
  run(device, 'set applications application x protocol tcp destination-port 9100');
  assert.ok(device.candidate.includes('set applications application x protocol tcp\nset applications application x destination-port 9100\n'));
});

test('single-valued statements replace', () => {
  const device = configuring();
  run(device, `${PRINT} then permit`, `${PRINT} then log session-init`, `${PRINT} then deny`);
  assert.ok(!device.candidate.includes(`${PRINT} then permit`));
  assert.ok(device.candidate.includes(`${PRINT} then deny`));
  assert.ok(device.candidate.includes(`${PRINT} then log session-init`));
  run(device, 'set security address-book global address web 10.10.10.21/32', 'set applications application web-alt destination-port 9443');
  assert.ok(!device.candidate.includes('address web 10.10.10.20/32'));
  assert.ok(device.candidate.includes('address web 10.10.10.21/32'));
  assert.ok(!device.candidate.includes('destination-port 8443'));
  assert.ok(device.candidate.includes('destination-port 9443'));
});

test('delete removes everything under a path', () => {
  const device = configuring();
  run(device, `deactivate security policies from-zone guest to-zone trust policy no-lan`, 'delete security policies from-zone guest to-zone trust policy no-lan');
  assert.ok(!device.candidate.includes('no-lan'));
  assert.deepEqual(device.exec('delete security policies from-zone guest to-zone trust policy no-lan'), { output: 'warning: statement not found', ok: true });
  assert.equal(device.exec('delete').ok, false);
});

test('insert moves a whole element', () => {
  const device = configuring();
  run(device, `${PRINT} match source-address guests`, `${PRINT} then permit`);
  run(device, 'insert security policies from-zone guest to-zone trust policy print before policy no-lan');
  let lines = linesOf(device.candidate);
  assert.equal(lines.indexOf(`${PRINT} then permit`) + 1, lines.indexOf(`${NO_LAN} match source-address any`));
  run(device, 'insert security policies from-zone guest to-zone trust policy print after policy no-lan');
  lines = linesOf(device.candidate);
  assert.equal(lines.indexOf(`${PRINT} match source-address guests`), indexOfLast(lines, NO_LAN) + 1);
  assert.equal(device.exec('insert security policies from-zone guest to-zone trust policy print before policy nope').output, 'error: statement not found');
});

test('deactivate and activate', () => {
  const device = configuring();
  run(device, 'deactivate security policies from-zone guest to-zone trust policy no-lan');
  assert.ok(device.candidate.endsWith('\ndeactivate security policies from-zone guest to-zone trust policy no-lan\n'));
  run(device, 'set system host-name x');
  assert.match(linesOf(device.candidate).at(-1), /^deactivate /);
  run(device, 'activate security policies from-zone guest to-zone trust policy no-lan');
  assert.ok(!device.candidate.includes('deactivate'));
  assert.equal(device.exec('deactivate security policies from-zone guest to-zone trust policy nope').output, 'error: statement not found');
});

test('show pipes: compare, match, count', () => {
  const device = configuring();
  assert.equal(device.exec('show | compare').output, '');
  run(device, 'set applications application web-alt destination-port 9443');
  assert.equal(device.exec('show | compare').output, '- set applications application web-alt destination-port 8443\n+ set applications application web-alt destination-port 9443');
  assert.equal(createDevice(BRANCH_CONFIG).exec('show configuration security policies | match no-lan | count').output, 'Count: 5 lines');
  assert.equal(device.exec('run show configuration security policies | match no-lan | count').output, 'Count: 5 lines');
  assert.equal(device.exec('show security policies | match "policy no-lan" | count').output, 'Count: 5 lines');
});

test('commit check fails on each kind of bad candidate', () => {
  const cases = [
    [[`${PRINT} match source-address any destination-address any`, `${PRINT} then permit`], "Missing mandatory statement: 'application' in policy print (from-zone guest to-zone trust)"],
    [[`${NO_LAN} match source-address ghost`], "error: address 'ghost' is not defined (policy no-lan)"],
    [[`${NO_LAN} match application ghost`], "error: application 'ghost' is not defined (policy no-lan)"],
    [[`${NO_LAN} match application junos-ghost`], "error: application 'junos-ghost' is not a predefined application this simulator knows (policy no-lan)"],
    [['set security policies wibble'], 'error: syntax error or statement not simulated: set security policies wibble'],
    [['set security nat destination rule-set from-internet rule publish-web then destination-nat pool nope'], "error: pool 'nope' is not defined (rule publish-web)"],
  ];
  for (const [commands, message] of cases) {
    const device = configuring();
    run(device, ...commands);
    for (const command of ['commit check', 'commit']) {
      const result = device.exec(command);
      assert.equal(result.ok, false);
      assert.ok(result.output.includes(message), result.output);
      assert.ok(result.output.endsWith('\nerror: configuration check-out failed'));
    }
    assert.equal(device.active, device.base);
    assert.equal(device.commits.length, 1);
  }
});

test('commit and rollback', () => {
  const device = configuring();
  run(device, 'set system host-name x', 'commit comment "one"');
  assert.equal(device.active, device.candidate);
  assert.deepEqual(device.commits[0], { config: device.active, confirmed: false, comment: 'one', kind: 'commit' });
  assert.equal(device.exec('run show system commit').output, '0 commit "one"\n1 base');
  assert.equal(device.exec('rollback 7').output, 'error: rollback 7 does not exist');
  run(device, 'rollback 1', 'commit and-quit');
  assert.equal(device.active, BRANCH_CONFIG);
  assert.equal(device.mode, 'operational');
});

test('commit confirmed then commit keeps the change', () => {
  const device = configuring();
  run(device, 'set system host-name x');
  assert.equal(device.exec('commit confirmed').output, 'commit confirmed will be automatically rolled back in 10 minutes unless confirmed\ncommit complete');
  assert.equal(device.pendingConfirm, true);
  run(device, 'commit');
  assert.equal(device.pendingConfirm, false);
  assert.deepEqual(device.endSession(), { rolledBack: false, uncommitted: false });
  assert.match(device.active, /host-name x/);
  assert.equal(device.commits.some((entry) => entry.confirmed), true);
});

test('an unconfirmed commit rolls back at session end', () => {
  const device = configuring();
  run(device, 'set system host-name x', 'commit confirmed 2', 'set system host-name y', 'commit confirmed');
  const first = device.endSession();
  assert.deepEqual(first, { rolledBack: true, uncommitted: false });
  assert.equal(device.active, device.base);
  assert.equal(device.candidate, device.base);
  assert.equal(device.commits[0].config, device.active);
  assert.equal(device.commits[0].kind, 'rollback');
  assert.deepEqual(device.endSession(), first);
});

test('session end reports uncommitted changes', () => {
  const device = configuring();
  run(device, 'set system host-name x');
  assert.deepEqual(device.endSession(), { rolledBack: false, uncommitted: true });
});

test('test packet walks the active config', () => {
  const device = configuring();
  run(device, 'delete security policies from-zone guest to-zone trust');
  const result = device.exec('run test packet from 172.16.50.30 to 10.10.10.40 tcp port 9100');
  assert.ok(result.ok, result.output);
  assert.match(result.output.split('\n')[0], /^Dropped: .*no-lan/);
  assert.match(result.output, /\n {2}policy  stop    /);
  assert.ok(result.output.endsWith('\n(simulator-only command; real Junos has no "test packet")'));
  run(device, 'run test packet from 172.16.50.30 to 10.10.10.40 icmp ingress ge-0/0/2');
  assert.match(device.exec('run test packet from nowhere to 10.10.10.40 tcp port 1').output, /^error: /);
});

test('refused commands say why', () => {
  const unknown = 'error: unknown command (simulator). Type help for the commands it understands.';
  const hint = 'error: not simulated. Use: test packet from <source-ip> to <destination-ip> <tcp|udp> port <n>';
  const device = createDevice(BRANCH_CONFIG);
  assert.equal(device.exec('show security match-policies from-zone a').output, hint);
  assert.equal(device.exec('frobnicate').output, unknown);
  assert.equal(device.exec('show configuration | last').output, 'error: pipe not simulated: last');
  run(device, 'help', '?', 'exit', 'configure');
  assert.equal(device.exec('show security match-policies from-zone a').output, hint);
  assert.equal(device.exec('edit security').output, 'error: not simulated. Give full paths from the top, for example: set security policies …');
  assert.equal(device.exec('run configure').output, unknown);
  assert.equal(device.exec('set a b | match x').output, 'error: pipe not simulated: match');
  run(device, 'help', 'top', 'set system host-name x');
  assert.equal(device.exec('exit').output, 'The configuration has been changed but not committed\nExiting configuration mode');
  assert.equal(device.exec('configure').output, 'Entering configuration mode\nThe configuration has been changed but not committed');
});

test('execAll and history', () => {
  const device = createDevice(BRANCH_CONFIG);
  const results = device.execAll('configure\n\n  set system host-name x  \nbogus\n');
  assert.deepEqual(results.map((entry) => [entry.command, entry.ok]), [['configure', true], ['set system host-name x', true], ['bogus', false]]);
  assert.deepEqual(device.history, results);
});

test('show configuration in configuration mode is refused, not empty', () => {
  const device = configuring();
  for (const command of ['show configuration', 'show configuration | compare']) {
    assert.deepEqual(device.exec(command), { output: 'error: not simulated. In configuration mode use: show, show | compare, or run show configuration', ok: false });
  }
  run(device, 'run show configuration');
});

test('delete, deactivate and activate expand their path as set does', () => {
  const device = configuring();
  const web = 'security policies from-zone untrust to-zone trust policy web-in match';
  run(device, `deactivate ${web} application [ junos-https web-alt ]`);
  assert.equal(linesOf(device.candidate).filter((line) => line.startsWith('deactivate ')).length, 2);
  run(device, `activate ${web} application [ junos-https web-alt ]`);
  assert.equal(device.candidate, device.base);
  run(device, `delete ${web} application [ junos-https web-alt ]`, 'delete applications application web-alt protocol tcp destination-port 8443');
  assert.ok(!device.candidate.includes(`${web} application`));
  assert.ok(!device.candidate.includes('applications application web-alt'));
  assert.equal(device.exec(`delete ${web} application [ a b ]`).output, 'warning: statement not found');
  assert.equal(device.exec(`deactivate ${web} application [ a b ]`).output, 'error: statement not found');
});

test('pipes never filter an error', () => {
  const device = createDevice(BRANCH_CONFIG);
  const result = device.exec('test packet from nowhere to 10.10.10.40 tcp port 1 | match x');
  assert.equal(result.ok, false);
  assert.match(result.output, /^error: /);
});

test('set and delete leave no orphan deactivate', () => {
  const device = configuring();
  run(device, 'deactivate security address-book global address web 10.10.10.20/32', 'set security address-book global address web 10.10.10.21/32');
  assert.ok(!device.candidate.includes('deactivate'));
  run(device, `deactivate security policies from-zone guest to-zone trust policy no-lan then`);
  run(device, `delete ${NO_LAN.slice(4)} then deny`, `delete ${NO_LAN.slice(4)} then log`);
  assert.ok(!device.candidate.includes('deactivate'));
});

test('a successful commit check confirms a pending commit confirmed', () => {
  const device = configuring();
  run(device, 'set system host-name x', 'commit confirmed', 'commit check');
  assert.equal(device.pendingConfirm, false);
  assert.equal(device.endSession().rolledBack, false);
});

test('a policy with no action, and a global policy with an undefined address, fail', () => {
  const noAction = configuring();
  run(noAction, `${PRINT} match source-address any destination-address any application any`);
  assert.ok(noAction.exec('commit check').output.includes("Missing mandatory statement: 'then' in policy print"));
  const global = configuring();
  run(global, 'set security policies global policy g match source-address ghost destination-address any application any', 'set security policies global policy g then deny');
  assert.ok(global.exec('commit check').output.includes("error: address 'ghost' is not defined (policy g)"));
});

test('groups and apply-groups fail commit', () => {
  for (const command of ['set groups g security policies default-policy permit-all', 'set apply-groups g', 'set security apply-groups-except g']) {
    const device = configuring();
    run(device, command);
    const result = device.exec('commit');
    assert.equal(result.ok, false, command);
    assert.ok(result.output.includes('error: groups and apply-groups are not simulated'), result.output);
  }
});

test('a destination pool keeps its address and its port', () => {
  const pool = 'set security nat destination pool web-server address';
  const device = configuring();
  run(device, `${pool} port 8443`);
  assert.ok(device.candidate.includes(`${pool} 10.10.10.20/32\n${pool} port 8443\n`));
  run(device, `${pool} port 9443`, `${pool} 10.10.10.21/32`);
  assert.deepEqual(linesOf(device.candidate).filter((line) => line.startsWith(pool)).sort(), [`${pool} 10.10.10.21/32`, `${pool} port 9443`]);
  run(device, `${pool} 10.10.10.22/32 port 80`, `${pool} 10.10.10.23/32`);
  assert.deepEqual(linesOf(device.candidate).filter((line) => line.startsWith(pool)).sort(), [`${pool} 10.10.10.23/32`, `${pool} port 80`]);
  run(device, 'commit check');
});

test('permit tunnel fails commit', () => {
  const device = configuring();
  run(device, `${PRINT} match source-address any destination-address any application any`, `${PRINT} then permit tunnel ipsec-vpn v`);
  const result = device.exec('commit');
  assert.equal(result.ok, false);
  assert.ok(result.output.includes('error: permit tunnel is not simulated'), result.output);
});

test('an undefined member of an address-set or application-set fails commit', () => {
  const addressSet = 'set security address-book global address-set servers';
  const applicationSet = 'set applications application-set apps';
  const cases = [
    [`${addressSet} address app3`, "error: address 'app3' is not defined (address-set servers)"],
    [`${addressSet} address-set nope`, "error: address-set 'nope' is not defined (address-set servers)"],
    [`${applicationSet} application nope`, "error: application 'nope' is not defined (application-set apps)"],
    [`${applicationSet} application junos-ghost`, "error: application 'junos-ghost' is not a predefined application this simulator knows (application-set apps)"],
    [`${applicationSet} application-set nope`, "error: application-set 'nope' is not defined (application-set apps)"],
  ];
  for (const [command, message] of cases) {
    const device = configuring();
    run(device, command);
    const result = device.exec('commit');
    assert.equal(result.ok, false, command);
    assert.ok(result.output.includes(message), result.output);
  }
});

test('sets whose members are all defined commit', () => {
  const device = configuring();
  run(
    device,
    'set security address-book global address-set servers address web',
    'set security address-book global address-set all address-set servers',
    'set security zones security-zone trust address-book address-set inside address printer',
    'set applications application-set apps application web-alt',
    'set applications application-set apps application junos-https',
    'set applications application-set more application-set apps',
    'commit',
  );
});
