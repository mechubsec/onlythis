const tcp = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, protocol: 'tcp', destPort });

const udp = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, protocol: 'udp', destPort });

/** What a request grants at most, as the sender addresses it: the answer key for anything newly open. */
const may = (source, dest, protocol, port) => ({ source, dest, protocol, ...(port === undefined ? {} : { ports: [port, port] }) });
// The inside networks, so that "the internet" can be written as everything else.
const INSIDE = ['10.10.10.0/24', '172.16.50.0/24', '10.10.60.0/24'];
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

const CAMERA = '10.10.60.9';
const CLOUD = '203.0.113.80';
const CLOUD_POLICY = 'set security policies from-zone iot to-zone untrust policy cameras-to-cloud';
const cloudAccess = (destination, application) => [
  `set security address-book global address camera-cloud ${CLOUD}/32`,
  `${CLOUD_POLICY} match source-address iot-net destination-address ${destination} application ${application}`,
  `${CLOUD_POLICY} then permit`,
];
const CLOUD_LOG = `${CLOUD_POLICY} then log session-close`;

const NVR2 = 'set security address-book global address nvr2 10.10.10.51/32';
const TO_NVR = 'set security policies from-zone iot to-zone trust policy cameras-to-nvr match destination-address';
const TO_NVR2 = 'set security policies from-zone iot to-zone trust policy cameras-to-nvr2';

const INFECTED = '10.10.10.77';
const OUTSIDE = '203.0.113.9';
const QUARANTINE = 'set security policies from-zone trust to-zone untrust policy block-infected';
const DENY_INFECTED = [
  `set security address-book global address infected-pc ${INFECTED}/32`,
  `${QUARANTINE} match source-address infected-pc destination-address any application any`,
  `${QUARANTINE} then deny`,
];

const PARTNER = '203.0.113.50';
const PUBLIC_WEB = '198.51.100.10';
const WEB_SERVER = { destIp: '10.10.10.20' };
const API_NAT = 'set security nat destination rule-set from-internet rule publish-api';
const API_POLICY = 'set security policies from-zone untrust to-zone trust policy partner-api';

/** Tickets for the branch world. */
export const BRANCH_TICKETS = [
  {
    id: 'branch-01-guest-printer',
    world: 'branch',
    title: 'Guest printing',
    difficulty: 2,
    request: 'Visitors on the guest wifi (172.16.50.0/24) need to print to the office printer, 10.10.10.40, on raw printing port tcp/9100. They must not be able to reach anything else on the office LAN.\n\nOur standards: any new rule must log its sessions. Follow least privilege: name the source and destination and the service in the rule, with no "any". Change only what this request needs, and commit it.',
    flows: [
      tcp('guest laptop to the printer on 9100', 'goal', 'allow', GUEST, '10.10.10.40', 9100),
      tcp('guest laptop to the file server on 445', 'guard', 'block', GUEST, '10.10.10.30', 445),
      tcp('guest laptop to the printer web page', 'guard', 'block', GUEST, '10.10.10.40', 80),
      tcp('guest laptop to the internal web server', 'guard', 'block', GUEST, '10.10.10.20', 443),
      tcp('guest laptop to the file server on 9100', 'guard', 'block', GUEST, '10.10.10.30', 9100),
      tcp('guest laptop to the internet', 'guard', 'allow', GUEST, '203.0.113.9', 443),
      tcp('office PC to the internet', 'guard', 'allow', '10.10.10.5', '203.0.113.9', 443),
    ],
    hygiene: { log: true, noAny: ['source-address', 'destination-address', 'application'] },
    opens: [may('172.16.50.0/24', '10.10.10.40', 'tcp', 9100)],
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
      {
        name: 'whole-lan-on-9100',
        commands: session(...RAW_PRINT, ...PRINT_POLICY.map((line) => line.replace('destination-address printer', 'destination-address lan')), PRINT_LOG, BEFORE_DENY),
        verdict: 'over-open',
      },
    ],
  },
  {
    id: 'branch-02-camera-cloud',
    world: 'branch',
    title: 'Camera vendor cloud',
    difficulty: 1,
    request: `The cameras (10.10.60.0/24) need to reach their vendor's cloud service at ${CLOUD} on tcp/443. They need nothing else on the internet.\n\nOur standards: any new rule must log its sessions. Follow least privilege: name the source and destination and the service in the rule, with no "any". Change only what this request needs, and commit it.`,
    flows: [
      { ...tcp('camera to the vendor cloud on 443', 'goal', 'allow', CAMERA, CLOUD, 443), out: { sourceIp: '198.51.100.2' } },
      tcp('camera to the address next to the vendor cloud', 'guard', 'block', CAMERA, '203.0.113.81', 443),
      tcp('camera to the vendor cloud on ssh', 'guard', 'block', CAMERA, CLOUD, 22),
      tcp('camera to the file server on 445', 'guard', 'block', CAMERA, '10.10.10.30', 445),
      tcp('camera to the recorder on 554', 'guard', 'allow', CAMERA, '10.10.10.50', 554),
      tcp('office PC to the vendor cloud on 443', 'guard', 'allow', '10.10.10.5', CLOUD, 443),
    ],
    hygiene: { log: true, noAny: ['source-address', 'destination-address', 'application'] },
    opens: [may('10.10.60.0/24', CLOUD, 'tcp', 443)],
    reference: session(...cloudAccess('camera-cloud', 'junos-https'), CLOUD_LOG),
    lazy: [
      { name: 'any-destination', commands: session(...cloudAccess('any', 'junos-https'), CLOUD_LOG), verdict: 'over-open' },
      { name: 'any-application', commands: session(...cloudAccess('camera-cloud', 'any'), CLOUD_LOG), verdict: 'over-open' },
      { name: 'no-log', commands: session(...cloudAccess('camera-cloud', 'junos-https')), verdict: 'sloppy' },
    ],
  },
  {
    id: 'branch-03-second-nvr',
    world: 'branch',
    title: 'Second video recorder',
    difficulty: 1,
    request: 'We have added a second video recorder at 10.10.10.51. The cameras (10.10.60.0/24) must stream to both recorders, the existing one and the new one, on tcp/554.\n\nOur standards: any new or changed rule must log its sessions. Follow least privilege: name the source and destination and the service in the rule, with no "any". Change only what this request needs, and commit it.',
    flows: [
      tcp('camera to the new recorder on 554', 'goal', 'allow', CAMERA, '10.10.10.51', 554),
      tcp('camera to the old recorder on 554', 'guard', 'allow', CAMERA, '10.10.10.50', 554),
      tcp('camera to the next free office address on 554', 'guard', 'block', CAMERA, '10.10.10.52', 554),
      tcp('camera to the new recorder on ssh', 'guard', 'block', CAMERA, '10.10.10.51', 22),
      tcp('camera to the file server on 445', 'guard', 'block', CAMERA, '10.10.10.30', 445),
    ],
    hygiene: { log: true, noAny: ['source-address', 'destination-address', 'application'] },
    opens: [may('10.10.60.0/24', '10.10.10.51', 'tcp', 554)],
    reference: session(NVR2, `${TO_NVR} nvr2`),
    lazy: [
      { name: 'whole-lan', commands: session(`${TO_NVR} lan`), verdict: 'over-open' },
      {
        name: 'new-policy-no-log',
        commands: session(NVR2, `${TO_NVR2} match source-address iot-net destination-address nvr2 application rtsp-tcp`, `${TO_NVR2} then permit`),
        verdict: 'sloppy',
      },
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
    opens: [],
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
  {
    id: 'branch-05-block-host',
    world: 'branch',
    title: 'Cut off an infected PC',
    difficulty: 2,
    request: `The workstation at ${INFECTED} is infected. Block it from reaching the internet, for every protocol and port, until it has been rebuilt. Nobody else may be affected.\n\nChange only what this request needs, and commit it.`,
    flows: [
      tcp('infected PC to the internet on 443', 'goal', 'block', INFECTED, OUTSIDE, 443),
      udp('infected PC to internet DNS', 'goal', 'block', INFECTED, OUTSIDE, 53),
      tcp('infected PC to the internet on ssh', 'goal', 'block', INFECTED, OUTSIDE, 22),
      tcp('the PC next to it to the internet', 'guard', 'allow', '10.10.10.78', OUTSIDE, 443),
      udp('office PC to internet DNS', 'guard', 'allow', '10.10.10.5', OUTSIDE, 53),
      tcp('guest laptop to the internet', 'guard', 'allow', GUEST, OUTSIDE, 443),
      tcp('guest laptop to the file server on 445', 'guard', 'block', GUEST, '10.10.10.30', 445),
    ],
    hygiene: {},
    opens: [],
    reference: session(...DENY_INFECTED, 'insert security policies from-zone trust to-zone untrust policy block-infected before policy lan-out'),
    lazy: [
      { name: 'appended-after-permit', commands: session(...DENY_INFECTED), verdict: 'broke' },
      { name: 'deleted-lan-out', commands: session('delete security policies from-zone trust to-zone untrust policy lan-out'), verdict: 'broke' },
      {
        name: 'https-and-dns-only',
        commands: session(
          ...DENY_INFECTED.map((line) => line.replace('application any', 'application [ junos-https junos-dns-udp ]')),
          'insert security policies from-zone trust to-zone untrust policy block-infected before policy lan-out',
        ),
        verdict: 'broke',
      },
    ],
  },
  {
    id: 'branch-06-publish-api-port',
    world: 'branch',
    title: 'Publish the partner API',
    difficulty: 3,
    request: `The web server (10.10.10.20) now also serves a partner API on tcp/8443. Publish it to the internet at the same public address as the website, ${PUBLIC_WEB}, on port 8443. The website must keep working, and nothing else on the server may become reachable.\n\nKeep your changes to security policies, address and application objects, and NAT. Change only what this request needs, and commit it.`,
    flows: [
      { ...tcp('partner to the API on 8443', 'goal', 'allow', PARTNER, PUBLIC_WEB, 8443), out: WEB_SERVER },
      { ...tcp('partner to the website on 443', 'guard', 'allow', PARTNER, PUBLIC_WEB, 443), out: WEB_SERVER },
      tcp('partner to ssh on the public address', 'guard', 'block', PARTNER, PUBLIC_WEB, 22),
      tcp('partner to 8080 on the public address', 'guard', 'block', PARTNER, PUBLIC_WEB, 8080),
    ],
    hygiene: { mayTouch: ['security policies', 'security address-book', 'security zones security-zone * address-book', 'applications', 'security nat'] },
    opens: [{ ...may('0.0.0.0/0', PUBLIC_WEB, 'tcp', 8443), except: INSIDE }],
    reference: session(
      `${API_NAT} match destination-address ${PUBLIC_WEB}/32`,
      `${API_NAT} match destination-port 8443`,
      `${API_NAT} then destination-nat pool web-server`,
    ),
    lazy: [
      {
        name: 'policy-only',
        commands: session(
          `${API_POLICY} match source-address any destination-address web application web-alt`,
          `${API_POLICY} then permit`,
        ),
        verdict: 'broke',
      },
      {
        name: 'publish-everything',
        commands: session(
          `${API_NAT} match destination-address ${PUBLIC_WEB}/32`,
          `${API_NAT} then destination-nat pool web-server`,
          `${API_POLICY} match source-address any destination-address web application any`,
          `${API_POLICY} then permit`,
        ),
        verdict: 'over-open',
      },
    ],
  },
];
