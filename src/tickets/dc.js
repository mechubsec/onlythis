const tcp = (name, role, want, sourceIp, destIp, destPort) => ({ name, role, want, sourceIp, destIp, protocol: 'tcp', destPort });
const ping = (name, role, want, sourceIp, destIp) => ({ name, role, want, sourceIp, destIp, protocol: 'icmp' });
const session = (...commands) => ['configure', ...commands, 'commit'];
const app = (name, port) => [
  `set applications application ${name} protocol tcp`,
  `set applications application ${name} destination-port ${port}`,
];
const address = (name, ip) => `set security address-book global address ${name} ${ip}/32`;
const policy = (fromZone, toZone, name) => `security policies from-zone ${fromZone} to-zone ${toZone} policy ${name}`;
const permit = (fromZone, toZone, name, source, dest, application, { log = true } = {}) => [
  `set ${policy(fromZone, toZone, name)} match source-address ${source} destination-address ${dest} application ${application}`,
  `set ${policy(fromZone, toZone, name)} then permit`,
  ...(log ? [`set ${policy(fromZone, toZone, name)} then log session-close`] : []),
];
const beforeDeny = (fromZone, toZone, name) => `insert ${policy(fromZone, toZone, name)} before policy deny-log`;

/** What a request grants at most, as the sender addresses it: the answer key for anything newly open. */
const may = (source, dest, protocol, port) => ({ source, dest, protocol, ...(port === undefined ? {} : { ports: [port, port] }) });
// The inside networks, so that "the internet" can be written as everything else.
const INSIDE = ['10.20.10.0/24', '10.20.20.0/24', '10.20.30.0/24', '10.20.99.0/24'];
const internet = (dest, port) => ({ ...may('0.0.0.0/0', dest, 'tcp', port), except: INSIDE });
const WEB_SERVERS = ['10.20.10.11', '10.20.10.12'];
const APP_SERVERS = ['10.20.20.21', '10.20.20.22'];
const ALL_THREE = ['source-address', 'destination-address', 'application'];
const LEAST_PRIVILEGE = 'Least privilege: name the source hosts, the destination hosts and the service in the rule, with no "any".';

const REDIS_RULE = permit('app', 'db', 'app-to-redis', 'app-servers', 'redis', 'redis-tcp');

const WEB2_NAT = 'set security nat destination rule-set from-internet rule web2-vip';
const WEB2_POOL = 'set security nat destination pool web2-pool address 10.20.10.12/32';
const WEB2_NAT_RULE = [
  WEB2_POOL,
  `${WEB2_NAT} match destination-address 203.0.113.11/32`,
  `${WEB2_NAT} match destination-port 443`,
  `${WEB2_NAT} then destination-nat pool web2-pool`,
];

const DELETE_LEGACY = `delete ${policy('mgmt', 'app', 'legacy-mgmt-any')}`;
const JUMP_TO_APP = permit('mgmt', 'app', 'jump-ssh-app', 'jump', 'app-servers', 'junos-ssh');
const MONITOR_TO_APP = permit('mgmt', 'app', 'monitor-metrics', 'monitor', 'app-servers', 'node-exporter');

const PING_RULES = ['dmz', 'db'].flatMap((zone) => permit('mgmt', zone, 'monitor-ping', 'monitor', 'any', 'junos-icmp-ping', { log: false }));

const MOVE_JUMP = address('jump', '10.20.99.11');
const CONFIRMED = 'commit confirmed 5';

const grpc = (ports) => [
  ...app('grpc', ports),
  `set ${policy('dmz', 'app', 'web-to-app')} match application grpc`,
];

/** Tickets for the data-centre world. */
export const DC_TICKETS = [
  {
    id: 'dc-01-app-to-redis',
    world: 'dc',
    title: 'App servers to the Redis cache',
    difficulty: 2,
    request: `The app servers, 10.20.20.21 and 10.20.20.22, need to use the Redis cache at 10.20.30.40 on tcp/6379.\n\nStandard: new rules log sessions. ${LEAST_PRIVILEGE} Change only what this request needs, and commit it.`,
    flows: [
      tcp('app1 to Redis on 6379', 'goal', 'allow', '10.20.20.21', '10.20.30.40', 6379),
      tcp('app2 to Redis on 6379', 'goal', 'allow', '10.20.20.22', '10.20.30.40', 6379),
      tcp('app1 to the second database on 5432', 'guard', 'block', '10.20.20.21', '10.20.30.32', 5432),
      tcp('app1 to ssh on the Redis host', 'guard', 'block', '10.20.20.21', '10.20.30.40', 22),
      tcp('app1 to the database host on 6379', 'guard', 'block', '10.20.20.21', '10.20.30.31', 6379),
      tcp('web server to Redis on 6379', 'guard', 'block', '10.20.10.11', '10.20.30.40', 6379),
      tcp('unlisted app-tier host to Redis on 6379', 'guard', 'block', '10.20.20.99', '10.20.30.40', 6379),
      tcp('app1 to the database on 5432', 'guard', 'allow', '10.20.20.21', '10.20.30.31', 5432),
    ],
    hygiene: { log: true, noAny: ALL_THREE },
    opens: [...APP_SERVERS.map((app) => may(app, '10.20.30.40', 'tcp', 6379))],
    reference: session(...app('redis-tcp', 6379), ...REDIS_RULE, beforeDeny('app', 'db', 'app-to-redis')),
    lazy: [
      { name: 'appended-after-deny', commands: session(...app('redis-tcp', 6379), ...REDIS_RULE), verdict: 'broke' },
      {
        name: 'app-net-to-db-net-any',
        commands: session(...permit('app', 'db', 'app-to-db-all', 'app-net', 'db-net', 'any'), `insert ${policy('app', 'db', 'app-to-db-all')} before policy app-to-pg`),
        verdict: 'over-open',
      },
      {
        name: 'redis-port-to-db-net',
        commands: session(...app('redis-tcp', 6379), ...permit('app', 'db', 'app-to-redis', 'app-servers', 'db-net', 'redis-tcp'), beforeDeny('app', 'db', 'app-to-redis')),
        verdict: 'over-open',
      },
      {
        name: 'no-log',
        commands: session(...app('redis-tcp', 6379), ...permit('app', 'db', 'app-to-redis', 'app-servers', 'redis', 'redis-tcp', { log: false }), beforeDeny('app', 'db', 'app-to-redis')),
        verdict: 'sloppy',
      },
    ],
  },
  {
    id: 'dc-02-publish-web2',
    world: 'dc',
    title: 'Publish the second web server',
    difficulty: 3,
    request: 'Please publish web2 (10.20.10.12) to the internet at 203.0.113.11 on tcp/443. web1 stays published as it is.\n\nStandard: the rule that permits this traffic logs sessions. Least privilege: name the destination server and the service in the rule, with no "any" for either (the source is the whole internet). This change may touch security policy and NAT. Change only what this request needs, and commit it.',
    flows: [
      { ...tcp('internet user to web2 on 443', 'goal', 'allow', '198.51.100.77', '203.0.113.11', 443), out: { destIp: '10.20.10.12' } },
      { ...tcp('internet user to web1 on 443', 'guard', 'allow', '198.51.100.77', '203.0.113.10', 443), out: { destIp: '10.20.10.11' } },
      tcp('internet user to ssh on the web2 address', 'guard', 'block', '198.51.100.77', '203.0.113.11', 22),
      tcp('internet user to port 80 on the web2 address', 'guard', 'block', '198.51.100.77', '203.0.113.11', 80),
      tcp('internet user to the next public address on 443', 'guard', 'block', '198.51.100.77', '203.0.113.12', 443),
    ],
    hygiene: {
      log: true,
      noAny: ['destination-address', 'application'],
      mayTouch: ['security policies', 'security address-book', 'security zones security-zone * address-book', 'applications', 'security nat'],
    },
    opens: [
      internet('203.0.113.11', 443),
      // Junos matches policy after NAT, so the rule that publishes web2 also permits its private address.
      internet('10.20.10.12', 443),
    ],
    reference: session(...WEB2_NAT_RULE, `set ${policy('untrust', 'dmz', 'web-in')} match destination-address web2`),
    lazy: [
      { name: 'nat-only', commands: session(...WEB2_NAT_RULE), verdict: 'broke' },
      {
        name: 'all-ports-any-app',
        commands: session(
          WEB2_POOL,
          `${WEB2_NAT} match destination-address 203.0.113.11/32`,
          `${WEB2_NAT} then destination-nat pool web2-pool`,
          ...permit('untrust', 'dmz', 'web2-in', 'any', 'web2', 'any'),
        ),
        verdict: 'over-open',
      },
    ],
  },
  {
    id: 'dc-03-retire-update-mirror',
    world: 'dc',
    title: 'Retire the update mirror',
    difficulty: 1,
    request: 'The app servers (10.20.20.21 and 10.20.20.22) no longer use the update mirror at 198.51.100.50. Please remove that access. Change only what this request needs, and commit it.',
    flows: [
      tcp('app1 to the update mirror on 443', 'goal', 'block', '10.20.20.21', '198.51.100.50', 443),
      tcp('app2 to the update mirror on 443', 'goal', 'block', '10.20.20.22', '198.51.100.50', 443),
      tcp('app1 to the database on 5432', 'guard', 'allow', '10.20.20.21', '10.20.30.31', 5432),
      tcp('web1 to app1 on 8080', 'guard', 'allow', '10.20.10.11', '10.20.20.21', 8080),
      tcp('app1 to another internet host on 443', 'guard', 'block', '10.20.20.21', '198.51.100.51', 443),
    ],
    opens: [],
    reference: session(`delete ${policy('app', 'untrust', 'app-updates')}`, 'delete security address-book global address update-mirror'),
    lazy: [
      { name: 'deleted-too-much', commands: session('delete security policies from-zone app'), verdict: 'broke' },
      { name: 'address-only', commands: session('delete security address-book global address update-mirror'), verdict: 'broke' },
    ],
  },
  {
    id: 'dc-04-tighten-mgmt',
    world: 'dc',
    title: 'Tighten management access to the app tier',
    difficulty: 3,
    request: 'An audit flagged the policy legacy-mgmt-any: it lets the whole management network reach the app tier on anything. Please replace it. Afterwards the only access from management to the app tier should be:\n- the jump host (10.20.99.10) to the app servers (10.20.20.21 and 10.20.20.22) on ssh\n- the monitoring host (10.20.99.20) to the app servers on tcp/9100\n\nOther management access stays as it is. Change only what this request needs, and commit it.',
    flows: [
      tcp('backup server to ssh on app1', 'goal', 'block', '10.20.99.30', '10.20.20.21', 22),
      tcp('monitoring host to ssh on app1', 'goal', 'block', '10.20.99.20', '10.20.20.21', 22),
      tcp('jump host to app1 on 8080', 'goal', 'block', '10.20.99.10', '10.20.20.21', 8080),
      tcp('jump host to ssh on an unlisted app-tier host', 'goal', 'block', '10.20.99.10', '10.20.20.99', 22),
      tcp('backup server to app1 metrics on 9100', 'goal', 'block', '10.20.99.30', '10.20.20.21', 9100),
      tcp('jump host to ssh on app1', 'guard', 'allow', '10.20.99.10', '10.20.20.21', 22),
      tcp('monitoring host to app2 metrics on 9100', 'guard', 'allow', '10.20.99.20', '10.20.20.22', 9100),
      tcp('jump host to ssh on app2', 'guard', 'allow', '10.20.99.10', '10.20.20.22', 22),
      tcp('monitoring host to app1 metrics on 9100', 'guard', 'allow', '10.20.99.20', '10.20.20.21', 9100),
      tcp('jump host to ssh on the database', 'guard', 'allow', '10.20.99.10', '10.20.30.31', 22),
    ],
    opens: [],
    reference: session(...JUMP_TO_APP, ...MONITOR_TO_APP, DELETE_LEGACY),
    lazy: [
      { name: 'delete-only', commands: session(DELETE_LEGACY), verdict: 'broke' },
      { name: 'added-but-left-legacy', commands: session(...JUMP_TO_APP, ...MONITOR_TO_APP), verdict: 'broke' },
      {
        name: 'jump-any-application',
        commands: session(...permit('mgmt', 'app', 'jump-ssh-app', 'jump', 'app-servers', 'any'), ...MONITOR_TO_APP, DELETE_LEGACY),
        verdict: 'broke',
      },
      {
        name: 'metrics-from-whole-mgmt-net',
        commands: session(...JUMP_TO_APP, ...permit('mgmt', 'app', 'monitor-metrics', 'mgmt-net', 'app-net', 'node-exporter'), DELETE_LEGACY),
        verdict: 'broke',
      },
      {
        name: 'one-server-each',
        commands: session(
          ...permit('mgmt', 'app', 'jump-ssh-app', 'jump', 'app1', 'junos-ssh'),
          ...permit('mgmt', 'app', 'monitor-metrics', 'monitor', 'app2', 'node-exporter'),
          DELETE_LEGACY,
        ),
        verdict: 'broke',
      },
    ],
  },
  {
    id: 'dc-05-new-app-server',
    world: 'dc',
    title: 'Add app3 to the app tier',
    difficulty: 1,
    request: `A third app server, app3 (10.20.20.23), is joining the app tier. It needs the same access, inbound and outbound, that app1 and app2 have.\n\nStandard: the rules that permit its traffic log sessions. ${LEAST_PRIVILEGE} Change only what this request needs, and commit it.`,
    flows: [
      tcp('web1 to app3 on 8080', 'goal', 'allow', '10.20.10.11', '10.20.20.23', 8080),
      tcp('app3 to the database on 5432', 'goal', 'allow', '10.20.20.23', '10.20.30.31', 5432),
      tcp('app3 to the update mirror on 443', 'goal', 'allow', '10.20.20.23', '198.51.100.50', 443),
      tcp('unlisted app-tier host to the database on 5432', 'guard', 'block', '10.20.20.24', '10.20.30.31', 5432),
      tcp('web1 to ssh on app3', 'guard', 'block', '10.20.10.11', '10.20.20.23', 22),
      tcp('app3 to the second database on 5432', 'guard', 'block', '10.20.20.23', '10.20.30.32', 5432),
      tcp('app1 to the database on 5432', 'guard', 'allow', '10.20.20.21', '10.20.30.31', 5432),
    ],
    hygiene: { log: true, noAny: ALL_THREE },
    opens: [
      ...WEB_SERVERS.map((web) => may(web, '10.20.20.23', 'tcp', 8080)),
      may('10.20.20.23', '10.20.30.31', 'tcp', 5432),
      may('10.20.20.23', '198.51.100.50', 'tcp', 443),
    ],
    reference: session(address('app3', '10.20.20.23'), 'set security address-book global address-set app-servers address app3'),
    lazy: [
      {
        name: 'app-net-in-policies',
        commands: session(
          `delete ${policy('dmz', 'app', 'web-to-app')} match destination-address app-servers`,
          `set ${policy('dmz', 'app', 'web-to-app')} match destination-address app-net`,
          `delete ${policy('app', 'db', 'app-to-pg')} match source-address app-servers`,
          `set ${policy('app', 'db', 'app-to-pg')} match source-address app-net`,
        ),
        verdict: 'over-open',
      },
      {
        name: 'new-policy-after-deny',
        commands: session(
          address('app3', '10.20.20.23'),
          ...permit('dmz', 'app', 'web-to-app3', 'web-servers', 'app3', 'app-http'),
          ...permit('app', 'db', 'app3-to-pg', 'app3', 'pg1', 'postgres'),
        ),
        verdict: 'broke',
      },
      {
        name: 'own-rules-no-mirror',
        commands: session(
          address('app3', '10.20.20.23'),
          ...permit('dmz', 'app', 'web-to-app3', 'web-servers', 'app3', 'app-http'),
          beforeDeny('dmz', 'app', 'web-to-app3'),
          ...permit('app', 'db', 'app3-to-pg', 'app3', 'pg1', 'postgres'),
          beforeDeny('app', 'db', 'app3-to-pg'),
        ),
        verdict: 'broke',
      },
    ],
  },
  {
    id: 'dc-06-monitor-ping',
    world: 'dc',
    title: 'Let monitoring ping the web and database tiers',
    difficulty: 2,
    request: 'The monitoring host, 10.20.99.20, must be able to ping servers in the web tier and the database tier. Ping only.\n\nLeast privilege: name the source host and the service in the rule, with no "any" for either (the destination may be any server in the tier). Change only what this request needs, and commit it.',
    flows: [
      ping('monitoring host pings web1', 'goal', 'allow', '10.20.99.20', '10.20.10.11'),
      ping('monitoring host pings the database', 'goal', 'allow', '10.20.99.20', '10.20.30.31'),
      ping('monitoring host pings web2', 'goal', 'allow', '10.20.99.20', '10.20.10.12'),
      ping('monitoring host pings the Redis host', 'goal', 'allow', '10.20.99.20', '10.20.30.40'),
      ping('monitoring host pings an internet host', 'guard', 'block', '10.20.99.20', '198.51.100.9'),
      tcp('monitoring host to the database on 5432', 'guard', 'block', '10.20.99.20', '10.20.30.31', 5432),
      tcp('monitoring host to web1 on 443', 'guard', 'block', '10.20.99.20', '10.20.10.11', 443),
      ping('backup server pings web1', 'guard', 'block', '10.20.99.30', '10.20.10.11'),
      tcp('jump host to ssh on the database', 'guard', 'allow', '10.20.99.10', '10.20.30.31', 22),
    ],
    hygiene: { noAny: ['source-address', 'application'] },
    opens: [
      may('10.20.99.20', '10.20.10.0/24', 'icmp'),
      may('10.20.99.20', '10.20.30.0/24', 'icmp'),
    ],
    reference: session(...PING_RULES),
    lazy: [
      {
        name: 'monitor-any-application',
        commands: session(...['dmz', 'db'].flatMap((zone) => permit('mgmt', zone, 'monitor-ping', 'monitor', 'any', 'any'))),
        verdict: 'over-open',
      },
      {
        name: 'whole-mgmt-net',
        commands: session(...['dmz', 'db'].flatMap((zone) => permit('mgmt', zone, 'monitor-ping', 'mgmt-net', 'any', 'junos-icmp-ping'))),
        verdict: 'over-open',
      },
      {
        name: 'two-hosts-only',
        commands: session(
          ...permit('mgmt', 'dmz', 'monitor-ping', 'monitor', 'web1', 'junos-icmp-ping'),
          ...permit('mgmt', 'db', 'monitor-ping', 'monitor', 'pg1', 'junos-icmp-ping'),
        ),
        verdict: 'broke',
      },
      {
        name: 'global-ping-policy',
        commands: session(
          'set security policies global policy monitor-ping match source-address monitor destination-address any application junos-icmp-ping',
          'set security policies global policy monitor-ping then permit',
        ),
        verdict: 'over-open',
      },
    ],
  },
  {
    id: 'dc-07-move-jump-host',
    world: 'dc',
    title: 'The jump host has a new address',
    difficulty: 3,
    request: 'The jump host has moved from 10.20.99.10 to 10.20.99.11. The new address needs the access the jump host has to the web and database tiers, and the old address must lose it.\n\nYou are connected to the firewall through the management network. Our standard for that: use commit confirmed, test, then confirm. Change only what this request needs.',
    flows: [
      tcp('new jump host to ssh on web1', 'goal', 'allow', '10.20.99.11', '10.20.10.11', 22),
      tcp('new jump host to ssh on the database', 'goal', 'allow', '10.20.99.11', '10.20.30.31', 22),
      tcp('old jump address to ssh on web1', 'goal', 'block', '10.20.99.10', '10.20.10.11', 22),
      tcp('old jump address to ssh on the database', 'goal', 'block', '10.20.99.10', '10.20.30.31', 22),
      tcp('monitoring host to ssh on web1', 'guard', 'block', '10.20.99.20', '10.20.10.11', 22),
      tcp('new jump host to web1 on 443', 'guard', 'block', '10.20.99.11', '10.20.10.11', 443),
      tcp('app1 to the database on 5432', 'guard', 'allow', '10.20.20.21', '10.20.30.31', 5432),
    ],
    hygiene: { commitConfirmed: true },
    opens: [
      may('10.20.99.11', '10.20.10.0/24', 'tcp', 22),
      may('10.20.99.11', '10.20.30.0/24', 'tcp', 22),
    ],
    reference: [
      'configure',
      MOVE_JUMP,
      CONFIRMED,
      'run test packet from 10.20.99.11 to 10.20.10.11 tcp port 22',
      'run test packet from 10.20.99.11 to 10.20.30.31 tcp port 22',
      'commit',
    ],
    lazy: [
      { name: 'plain-commit', commands: session(MOVE_JUMP), verdict: 'sloppy' },
      { name: 'never-confirmed', commands: ['configure', MOVE_JUMP, CONFIRMED], verdict: 'broke' },
      {
        name: 'second-address-added',
        commands: [
          'configure',
          address('jump-new', '10.20.99.11'),
          `set ${policy('mgmt', 'dmz', 'jump-ssh')} match source-address jump-new`,
          `set ${policy('mgmt', 'db', 'jump-ssh')} match source-address jump-new`,
          CONFIRMED,
          'commit',
        ],
        verdict: 'broke',
      },
    ],
  },
  {
    id: 'dc-08-grpc-port',
    world: 'dc',
    title: 'gRPC from web to app',
    difficulty: 1,
    request: `The web servers (10.20.10.11 and 10.20.10.12) now also call the app servers (10.20.20.21 and 10.20.20.22) over gRPC, tcp/50051. Please allow it.\n\nStandard: the rule that permits this traffic logs sessions. ${LEAST_PRIVILEGE} Change only what this request needs, and commit it.`,
    flows: [
      tcp('web1 to app1 gRPC on 50051', 'goal', 'allow', '10.20.10.11', '10.20.20.21', 50051),
      tcp('web2 to app2 gRPC on 50051', 'goal', 'allow', '10.20.10.12', '10.20.20.22', 50051),
      tcp('web1 to app1 on 50052', 'guard', 'block', '10.20.10.11', '10.20.20.21', 50052),
      tcp('web1 to ssh on app1', 'guard', 'block', '10.20.10.11', '10.20.20.21', 22),
      tcp('web1 to an unlisted app-tier host on 50051', 'guard', 'block', '10.20.10.11', '10.20.20.99', 50051),
      tcp('web1 to app1 on 8080', 'guard', 'allow', '10.20.10.11', '10.20.20.21', 8080),
      tcp('web1 to the database on 5432', 'guard', 'block', '10.20.10.11', '10.20.30.31', 5432),
    ],
    hygiene: { log: true, noAny: ALL_THREE },
    opens: [...WEB_SERVERS.flatMap((web) => APP_SERVERS.map((app) => may(web, app, 'tcp', 50051)))],
    reference: session(...grpc(50051)),
    lazy: [
      { name: 'port-range', commands: session(...grpc('50000-50100')), verdict: 'over-open' },
      { name: 'application-any', commands: session(`set ${policy('dmz', 'app', 'web-to-app')} match application any`), verdict: 'over-open' },
      {
        name: 'grpc-to-app-net',
        commands: session(...app('grpc', 50051), ...permit('dmz', 'app', 'web-to-app-grpc', 'web-servers', 'app-net', 'grpc'), beforeDeny('dmz', 'app', 'web-to-app-grpc')),
        verdict: 'over-open',
      },
    ],
  },
];
