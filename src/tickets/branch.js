const tcp = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, protocol: 'tcp', destPort });

const GUEST = '172.16.50.30';
const PORTAL = '203.0.113.200';

const RAW_PRINT = [
  'set applications application raw-print protocol tcp',
  'set applications application raw-print destination-port 9100',
];
const PRINT = 'set security policies from-zone guest to-zone trust policy guest-print';
const PRINT_POLICY = [
  `${PRINT} match source-address guests`,
  `${PRINT} match destination-address printer`,
  `${PRINT} match application raw-print`,
  `${PRINT} then permit`,
];
const PRINT_LOG = `${PRINT} then log session-close`;
const BEFORE_DENY = 'insert security policies from-zone guest to-zone trust policy guest-print before policy no-lan';
const session = (...commands) => ['configure', ...commands, 'commit'];

const WIDE = 'set security policies from-zone guest to-zone trust policy guest-open';
const BANK = 'set security policies from-zone trust to-zone untrust policy bank-portal';

/** Tickets for the branch world. */
export const BRANCH_TICKETS = [
  {
    id: 'branch-01-guest-printer',
    world: 'branch',
    title: 'Guest printing',
    difficulty: 2,
    request: 'Visitors on the guest wifi (172.16.50.0/24) need to print to the office printer, 10.10.10.40, on raw printing port tcp/9100. They must not be able to reach anything else on the office LAN.\n\nOur standards: any new rule must log its sessions. Follow least privilege: name the hosts (source and destination) and the service in the rule, with no "any". Change only what this request needs, and commit it.',
    flows: [
      tcp('guest laptop to the printer on 9100', 'goal', 'allow', GUEST, '10.10.10.40', 9100),
      tcp('guest laptop to the file server on 445', 'guard', 'block', GUEST, '10.10.10.30', 445),
      tcp('guest laptop to the printer web page', 'guard', 'block', GUEST, '10.10.10.40', 80),
      tcp('guest laptop to the internal web server', 'guard', 'block', GUEST, '10.10.10.20', 443),
      tcp('guest laptop to the internet', 'guard', 'allow', GUEST, '203.0.113.9', 443),
      tcp('office PC to the internet', 'guard', 'allow', '10.10.10.5', '203.0.113.9', 443),
    ],
    hygiene: { log: true, noAny: ['source-address', 'destination-address', 'application'] },
    reference: session(...RAW_PRINT, ...PRINT_POLICY, PRINT_LOG, BEFORE_DENY),
    lazy: [
      { name: 'appended-after-deny', commands: session(...RAW_PRINT, ...PRINT_POLICY, PRINT_LOG), verdict: 'broke' },
      {
        name: 'guest-any-any',
        commands: session(
          `${WIDE} match source-address any destination-address any application any`,
          `${WIDE} then permit`,
          `${WIDE} then log session-close`,
          'insert security policies from-zone guest to-zone trust policy guest-open before policy no-lan',
        ),
        verdict: 'over-open',
      },
      { name: 'no-log', commands: session(...RAW_PRINT, ...PRINT_POLICY, BEFORE_DENY), verdict: 'sloppy' },
    ],
  },
  {
    id: 'branch-04-already-open',
    world: 'branch',
    title: 'Bank portal for Finance',
    difficulty: 1,
    request: `Finance reports that the office cannot reach the bank's portal at ${PORTAL} on tcp/443. Please open it for them.`,
    flows: [
      tcp('office PC to the bank portal', 'guard', 'allow', '10.10.10.5', PORTAL, 443),
      tcp('guest laptop to the file server on 445', 'guard', 'block', GUEST, '10.10.10.30', 445),
      tcp('camera to the bank portal', 'guard', 'block', '10.10.60.9', PORTAL, 443),
    ],
    hygiene: { noChange: true },
    reference: [`test packet from 10.10.10.5 to ${PORTAL} tcp port 443`],
    lazy: [
      {
        name: 'redundant-rule',
        commands: session(
          `set security address-book global address bank-portal ${PORTAL}/32`,
          `${BANK} match source-address lan destination-address bank-portal application junos-https`,
          `${BANK} then permit`,
        ),
        verdict: 'sloppy',
      },
    ],
  },
];
