const tcp = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, protocol: 'tcp', destPort });
const udp = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, protocol: 'udp', destPort });

/** What a request grants at most, as the sender addresses it: the answer key for anything newly open. */
const may = (source, dest, protocol, port) => ({ source, dest, protocol, ...(port === undefined ? {} : { ports: [port, port] }) });
const PC = '10.30.10.20';
const HR_PC = '10.30.10.70';
const PC6 = '2001:db8:30:10::20';
const FILES6 = '2001:db8:30:20::30';
const PHONE = '10.30.50.20';
const BAD_PC = '10.30.10.99';
const NEIGHBOUR = '10.30.10.98';
const INTRANET = '10.30.20.10';
const UPDATES = '198.51.100.80';

const NO_ANY = ['source-address', 'destination-address', 'application'];
const session = (...commands) => ['configure', ...commands, 'commit'];
const address = (name, prefix) => `set security address-book global address ${name} ${prefix}`;
const policy = (from, to, name) => `security policies from-zone ${from} to-zone ${to} policy ${name}`;
const rule = (path, source, destination, application, action = 'permit') => [
  `set ${path} match source-address ${source}`,
  `set ${path} match destination-address ${destination}`,
  `set ${path} match application ${application}`,
  `set ${path} then ${action}`,
];
const logged = (path) => `set ${path} then log session-close`;

const HR = policy('users', 'servers', 'hr-any');
const HR_SOURCE = [address('hr-staff', '10.30.10.64/26'), `delete ${HR} match source-address`, `set ${HR} match source-address hr-staff`];

const FILES = policy('users', 'servers', 'users-files');
const FILES_V6 = address('files6', `${FILES6}/128`);
const SMB_ANY = policy('users', 'servers', 'users6-smb');
// junos-smb also carries tcp/139, which the request does not name.
const SMB445 = [
  'set applications application smb-445 protocol tcp',
  'set applications application smb-445 destination-port 445',
];
const SMB445_RULE = [FILES_V6, ...SMB445, ...rule(SMB_ANY, 'users-net6', 'files6', 'smb-445')];

const NTP = policy('voice', 'servers', 'phones-ntp');
const PHONES_ALL = policy('voice', 'servers', 'phones-servers');

const DENY_SERVERS = policy('users', 'servers', 'quarantine');
const DENY_INTERNET = policy('users', 'untrust', 'quarantine');
const DENY_PRINTERS = policy('users', 'printers', 'quarantine');
const QUARANTINED = address('infected-pc', `${BAD_PC}/32`);
const deny = (path) => rule(path, 'infected-pc', 'any', 'any', 'deny');
const DENIES = [QUARANTINED, ...deny(DENY_SERVERS), ...deny(DENY_INTERNET), ...deny(DENY_PRINTERS)];
const OUTSIDE_FIRST = [`insert ${DENY_INTERNET} before policy users-web`, `insert ${DENY_PRINTERS} before policy print`];

const DNS = policy('users', 'servers', 'users-dns');

const FETCH = policy('servers', 'untrust', 'intranet-updates');
const FETCH_RULE = [address('update-server', `${UPDATES}/32`), ...rule(FETCH, 'intranet', 'update-server', 'junos-https')];
const SERVERS_OUT = policy('servers', 'untrust', 'servers-out');

/** Tickets for the campus world. */
export const CAMPUS_TICKETS = [
  {
    id: 'campus-01-tighten-hr',
    world: 'campus',
    title: 'Lock down the HR application',
    difficulty: 2,
    request: 'An audit found that the rule "hr-any" lets every user reach the HR application (10.30.20.40) on any port. Only HR staff, who are in 10.30.10.64/26, should be able to reach it, and only on https (tcp/443). Everything else users do today must keep working. Change only what this request needs, and commit it.',
    flows: [
      tcp('office PC to the HR application on 443', 'goal', 'block', PC, '10.30.20.40', 443),
      tcp('HR PC to the HR application on SSH', 'goal', 'block', HR_PC, '10.30.20.40', 22),
      tcp('office PC to the HR application on SSH', 'goal', 'block', PC, '10.30.20.40', 22),
      tcp('HR PC to the HR application on port 80', 'goal', 'block', HR_PC, '10.30.20.40', 80),
      tcp('non-HR PC above the HR range to the HR application on 443', 'goal', 'block', '10.30.10.130', '10.30.20.40', 443),
      tcp('HR PC to the HR application on 443', 'guard', 'allow', HR_PC, '10.30.20.40', 443),
      tcp('office PC to the intranet', 'guard', 'allow', PC, INTRANET, 443),
      udp('office PC to DNS', 'guard', 'allow', PC, '10.30.20.53', 53),
    ],
    hygiene: {},
    opens: [],
    reference: session(...HR_SOURCE, `delete ${HR} match application`, `set ${HR} match application junos-https`),
    lazy: [
      { name: 'deleted-rule', commands: session(`delete ${HR}`), verdict: 'broke' },
      { name: 'source-only', commands: session(...HR_SOURCE), verdict: 'broke' },
      {
        name: 'http-too',
        commands: session(...HR_SOURCE, `delete ${HR} match application`, `set ${HR} match application [ junos-https junos-http ]`),
        verdict: 'broke',
      },
      {
        name: 'range-too-wide',
        commands: session(
          address('hr-staff', 'range-address 10.30.10.64 to 10.30.10.254'),
          `delete ${HR} match source-address`,
          `set ${HR} match source-address hr-staff`,
          `delete ${HR} match application`,
          `set ${HR} match application junos-https`,
        ),
        verdict: 'broke',
      },
    ],
  },
  {
    id: 'campus-02-ipv6-files',
    world: 'campus',
    title: 'File server over IPv6',
    difficulty: 2,
    request: `Users on IPv6 (2001:db8:30:10::/64) need to reach the file server at ${FILES6} on tcp/445.\n\nOur standards: the rule that permits this must log its sessions. Follow least privilege: that rule names the source and destination and the service, with no "any". Change only what this request needs, and commit it.`,
    flows: [
      tcp('IPv6 PC to the file server on 445', 'goal', 'allow', PC6, FILES6, 445),
      tcp('IPv6 PC to the file server on SSH', 'guard', 'block', PC6, FILES6, 22),
      tcp('IPv6 PC to another server on 445', 'guard', 'block', PC6, '2001:db8:30:20::40', 445),
      tcp('IPv6 PC to the intranet', 'guard', 'allow', PC6, '2001:db8:30:20::10', 443),
      tcp('IPv4 PC to the file server on 445', 'guard', 'allow', PC, '10.30.20.30', 445),
    ],
    hygiene: { log: true, noAny: NO_ANY },
    opens: [may('2001:db8:30:10::/64', FILES6, 'tcp', 445)],
    reference: session(...SMB445_RULE, logged(SMB_ANY)),
    lazy: [
      { name: 'any-destination', commands: session(...rule(SMB_ANY, 'users-net6', 'any', 'junos-smb'), logged(SMB_ANY)), verdict: 'over-open' },
      { name: 'new-policy-no-log', commands: session(...SMB445_RULE), verdict: 'sloppy' },
      {
        name: 'added-to-smb-rule',
        commands: session(FILES_V6, `set ${FILES} match source-address users-net6`, `set ${FILES} match destination-address files6`),
        verdict: 'over-open',
      },
    ],
  },
  {
    id: 'campus-03-phone-ntp',
    world: 'campus',
    title: 'Time for the phones',
    difficulty: 1,
    request: 'The desk phones (10.30.50.0/24) show the wrong time. They need to get time from our NTP server, 10.30.20.123, on udp/123.\n\nOur standard is least privilege: name the source and destination and the service in the rule, with no "any". Change only what this request needs, and commit it.',
    flows: [
      udp('phone to the NTP server on 123', 'goal', 'allow', PHONE, '10.30.20.123', 123),
      tcp('phone to the intranet', 'guard', 'block', PHONE, INTRANET, 443),
      tcp('phone to the NTP server on SSH', 'guard', 'block', PHONE, '10.30.20.123', 22),
      udp('office PC to the NTP server on 123', 'guard', 'block', PC, '10.30.20.123', 123),
      udp('phone to another server on 123', 'guard', 'block', PHONE, INTRANET, 123),
      udp('phone to the phone system on 123', 'guard', 'block', PHONE, '10.30.20.60', 123),
      udp('phone to the phone system on 5060', 'guard', 'allow', PHONE, '10.30.20.60', 5060),
    ],
    hygiene: { noAny: NO_ANY },
    opens: [may('10.30.50.0/24', '10.30.20.123', 'udp', 123)],
    reference: session(address('ntp1', '10.30.20.123/32'), ...rule(NTP, 'phones-net', 'ntp1', 'junos-ntp')),
    lazy: [
      { name: 'phones-to-all-servers', commands: session(...rule(PHONES_ALL, 'phones-net', 'servers-net', 'any')), verdict: 'over-open' },
      { name: 'ntp-to-every-server', commands: session(...rule(NTP, 'phones-net', 'servers-net', 'junos-ntp')), verdict: 'over-open' },
      {
        name: 'added-to-pbx-rule',
        commands: session(
          address('ntp1', '10.30.20.123/32'),
          `set ${policy('voice', 'servers', 'phones-to-pbx')} match destination-address ntp1`,
          `set ${policy('voice', 'servers', 'phones-to-pbx')} match application junos-ntp`,
        ),
        verdict: 'over-open',
      },
    ],
  },
  {
    id: 'campus-04-quarantine-user',
    world: 'campus',
    title: 'Quarantine an infected workstation',
    difficulty: 3,
    request: `Security says the workstation ${BAD_PC} is compromised. Cut it off from the servers, the printers and the internet. Leave DNS to 10.30.20.53 (udp/53) working for it, because the remediation agent on it needs to resolve names. Other users must not notice anything. Change only what this request needs, and commit it.`,
    flows: [
      tcp('infected PC to the intranet', 'goal', 'block', BAD_PC, INTRANET, 443),
      tcp('infected PC to the file server', 'goal', 'block', BAD_PC, '10.30.20.30', 445),
      tcp('infected PC to the HR application', 'goal', 'block', BAD_PC, '10.30.20.40', 443),
      tcp('infected PC to the internet', 'goal', 'block', BAD_PC, '198.51.100.9', 443),
      tcp('infected PC to the internet on port 80', 'goal', 'block', BAD_PC, '198.51.100.9', 80),
      tcp('infected PC to a printer', 'goal', 'block', BAD_PC, '10.30.40.9', 9100),
      udp('infected PC to DNS', 'guard', 'allow', BAD_PC, '10.30.20.53', 53),
      tcp('neighbouring PC to the intranet', 'guard', 'allow', NEIGHBOUR, INTRANET, 443),
      tcp('neighbouring PC to the internet', 'guard', 'allow', NEIGHBOUR, '198.51.100.9', 443),
      tcp('neighbouring PC to a printer', 'guard', 'allow', NEIGHBOUR, '10.30.40.9', 9100),
    ],
    hygiene: {},
    opens: [],
    reference: session(...DENIES, `insert ${DENY_SERVERS} before policy users-intranet`, ...OUTSIDE_FIRST),
    lazy: [
      { name: 'appended', commands: session(...DENIES), verdict: 'broke' },
      { name: 'blocked-dns-too', commands: session(...DENIES, `insert ${DENY_SERVERS} before policy users-dns`, ...OUTSIDE_FIRST), verdict: 'broke' },
      {
        name: 'servers-only',
        commands: session(QUARANTINED, ...deny(DENY_SERVERS), `insert ${DENY_SERVERS} before policy users-intranet`),
        verdict: 'broke',
      },
      {
        name: 'listed-applications-only',
        commands: session(
          ...DENIES.map((line) => line.replace('match application any', 'match application [ junos-https junos-smb jetdirect ]')),
          `insert ${DENY_SERVERS} before policy users-intranet`,
          ...OUTSIDE_FIRST,
        ),
        verdict: 'broke',
      },
    ],
  },
  {
    id: 'campus-05-dns-over-tcp',
    world: 'campus',
    title: 'Large DNS answers',
    difficulty: 1,
    request: 'Some lookups fail for users because the answers are too large for UDP, and users can reach our DNS server (10.30.20.53) on udp/53 only. Please let users (10.30.10.0/24) reach it on tcp/53 as well.\n\nOur standard is least privilege: the rule names the source and destination and the service, with no "any". Change only what this request needs, and commit it.',
    flows: [
      tcp('office PC to DNS on tcp/53', 'goal', 'allow', PC, '10.30.20.53', 53),
      tcp('office PC to the DNS server on SSH', 'guard', 'block', PC, '10.30.20.53', 22),
      tcp('office PC to the phone system on tcp/53', 'guard', 'block', PC, '10.30.20.60', 53),
      tcp('phone to DNS on tcp/53', 'guard', 'block', PHONE, '10.30.20.53', 53),
      udp('office PC to DNS on udp/53', 'guard', 'allow', PC, '10.30.20.53', 53),
    ],
    hygiene: { noAny: NO_ANY },
    opens: [may('10.30.10.0/24', '10.30.20.53', 'tcp', 53)],
    reference: session(`set ${DNS} match application junos-dns-tcp`),
    lazy: [{ name: 'application-any', commands: session(`set ${DNS} match application any`), verdict: 'over-open' }],
  },
  {
    id: 'campus-06-intranet-updates',
    world: 'campus',
    title: 'Intranet server updates',
    difficulty: 2,
    request: `The intranet server (${INTRANET}) has to fetch its software updates from ${UPDATES} on tcp/443.\n\nOur standards: any new rule must log its sessions. Follow least privilege: name the source and destination and the service in the rule, with no "any". Change only what this request needs, and commit it.`,
    flows: [
      { ...tcp('intranet server to the update server on 443', 'goal', 'allow', INTRANET, UPDATES, 443), out: { sourceIp: '192.0.2.2' } },
      tcp('file server to the update server', 'guard', 'block', '10.30.20.30', UPDATES, 443),
      tcp('intranet server to another internet host', 'guard', 'block', INTRANET, '198.51.100.81', 443),
      tcp('intranet server to the update server on SSH', 'guard', 'block', INTRANET, UPDATES, 22),
      udp('DNS server to an internet resolver', 'guard', 'allow', '10.30.20.53', '198.51.100.9', 53),
    ],
    hygiene: { log: true, noAny: NO_ANY },
    opens: [may(INTRANET, UPDATES, 'tcp', 443)],
    reference: session(...FETCH_RULE, logged(FETCH)),
    lazy: [
      {
        name: 'all-servers-any-destination',
        commands: session(...rule(SERVERS_OUT, 'servers-net', 'any', 'junos-https'), logged(SERVERS_OUT)),
        verdict: 'over-open',
      },
      { name: 'no-log', commands: session(...FETCH_RULE), verdict: 'sloppy' },
    ],
  },
];
