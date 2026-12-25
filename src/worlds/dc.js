/** A data-centre edge: internet, web tier, app tier, database tier and a management network. Documentation and private addresses only. */
export const DC_CONFIG = `set interfaces ge-0/0/0 unit 0 description "to the internet"
set interfaces ge-0/0/0 unit 0 family inet address 203.0.113.2/24
set interfaces ge-0/0/1 unit 0 description "web tier"
set interfaces ge-0/0/1 unit 0 family inet address 10.20.10.1/24
set interfaces ge-0/0/2 unit 0 description "app tier"
set interfaces ge-0/0/2 unit 0 family inet address 10.20.20.1/24
set interfaces ge-0/0/3 unit 0 description "database tier"
set interfaces ge-0/0/3 unit 0 family inet address 10.20.30.1/24
set interfaces ge-0/0/4 unit 0 description "management"
set interfaces ge-0/0/4 unit 0 family inet address 10.20.99.1/24
set routing-options static route 0.0.0.0/0 next-hop 203.0.113.1
set security screen ids-option edge tcp land
set security zones security-zone untrust screen edge
set security zones security-zone untrust interfaces ge-0/0/0.0
set security zones security-zone dmz interfaces ge-0/0/1.0
set security zones security-zone app interfaces ge-0/0/2.0
set security zones security-zone db interfaces ge-0/0/3.0
set security zones security-zone mgmt host-inbound-traffic system-services ssh
set security zones security-zone mgmt interfaces ge-0/0/4.0
set security address-book global address web1 10.20.10.11/32
set security address-book global address web2 10.20.10.12/32
set security address-book global address app1 10.20.20.21/32
set security address-book global address app2 10.20.20.22/32
set security address-book global address pg1 10.20.30.31/32
set security address-book global address pg2 10.20.30.32/32
set security address-book global address redis 10.20.30.40/32
set security address-book global address jump 10.20.99.10/32
set security address-book global address monitor 10.20.99.20/32
set security address-book global address backup 10.20.99.30/32
set security address-book global address update-mirror 198.51.100.50/32
set security address-book global address app-net 10.20.20.0/24
set security address-book global address db-net 10.20.30.0/24
set security address-book global address mgmt-net 10.20.99.0/24
set security address-book global address-set web-servers address web1
set security address-book global address-set web-servers address web2
set security address-book global address-set app-servers address app1
set security address-book global address-set app-servers address app2
set applications application app-http protocol tcp
set applications application app-http destination-port 8080
set applications application postgres protocol tcp
set applications application postgres destination-port 5432
set applications application node-exporter protocol tcp
set applications application node-exporter destination-port 9100
set security nat destination pool web1-pool address 10.20.10.11/32
set security nat destination rule-set from-internet from zone untrust
set security nat destination rule-set from-internet rule web-vip match destination-address 203.0.113.10/32
set security nat destination rule-set from-internet rule web-vip match destination-port 443
set security nat destination rule-set from-internet rule web-vip then destination-nat pool web1-pool
set security nat source rule-set to-internet from zone app
set security nat source rule-set to-internet to zone untrust
set security nat source rule-set to-internet rule hide match source-address 0.0.0.0/0
set security nat source rule-set to-internet rule hide then source-nat interface
set security policies from-zone untrust to-zone dmz policy web-in match source-address any
set security policies from-zone untrust to-zone dmz policy web-in match destination-address web1
set security policies from-zone untrust to-zone dmz policy web-in match application junos-https
set security policies from-zone untrust to-zone dmz policy web-in then permit
set security policies from-zone untrust to-zone dmz policy web-in then log session-close
set security policies from-zone dmz to-zone app policy web-to-app match source-address web-servers
set security policies from-zone dmz to-zone app policy web-to-app match destination-address app-servers
set security policies from-zone dmz to-zone app policy web-to-app match application app-http
set security policies from-zone dmz to-zone app policy web-to-app then permit
set security policies from-zone dmz to-zone app policy web-to-app then log session-close
set security policies from-zone dmz to-zone app policy deny-log match source-address any
set security policies from-zone dmz to-zone app policy deny-log match destination-address any
set security policies from-zone dmz to-zone app policy deny-log match application any
set security policies from-zone dmz to-zone app policy deny-log then deny
set security policies from-zone dmz to-zone app policy deny-log then log session-init
set security policies from-zone app to-zone db policy app-to-pg match source-address app-servers
set security policies from-zone app to-zone db policy app-to-pg match destination-address pg1
set security policies from-zone app to-zone db policy app-to-pg match application postgres
set security policies from-zone app to-zone db policy app-to-pg then permit
set security policies from-zone app to-zone db policy app-to-pg then log session-close
set security policies from-zone app to-zone db policy deny-log match source-address any
set security policies from-zone app to-zone db policy deny-log match destination-address any
set security policies from-zone app to-zone db policy deny-log match application any
set security policies from-zone app to-zone db policy deny-log then deny
set security policies from-zone app to-zone db policy deny-log then log session-init
set security policies from-zone app to-zone untrust policy app-updates match source-address app-servers
set security policies from-zone app to-zone untrust policy app-updates match destination-address update-mirror
set security policies from-zone app to-zone untrust policy app-updates match application junos-https
set security policies from-zone app to-zone untrust policy app-updates then permit
set security policies from-zone app to-zone untrust policy app-updates then log session-close
set security policies from-zone mgmt to-zone dmz policy jump-ssh match source-address jump
set security policies from-zone mgmt to-zone dmz policy jump-ssh match destination-address any
set security policies from-zone mgmt to-zone dmz policy jump-ssh match application junos-ssh
set security policies from-zone mgmt to-zone dmz policy jump-ssh then permit
set security policies from-zone mgmt to-zone dmz policy jump-ssh then log session-close
set security policies from-zone mgmt to-zone app policy legacy-mgmt-any match source-address mgmt-net
set security policies from-zone mgmt to-zone app policy legacy-mgmt-any match destination-address app-net
set security policies from-zone mgmt to-zone app policy legacy-mgmt-any match application any
set security policies from-zone mgmt to-zone app policy legacy-mgmt-any then permit
set security policies from-zone mgmt to-zone db policy jump-ssh match source-address jump
set security policies from-zone mgmt to-zone db policy jump-ssh match destination-address any
set security policies from-zone mgmt to-zone db policy jump-ssh match application junos-ssh
set security policies from-zone mgmt to-zone db policy jump-ssh then permit
set security policies from-zone mgmt to-zone db policy jump-ssh then log session-close
set security policies from-zone db to-zone mgmt policy db-backup match source-address pg1
set security policies from-zone db to-zone mgmt policy db-backup match destination-address backup
set security policies from-zone db to-zone mgmt policy db-backup match application junos-ssh
set security policies from-zone db to-zone mgmt policy db-backup then permit
set security policies from-zone db to-zone mgmt policy db-backup then log session-close
`;

/** What a person needs to know about this network before reading its config. */
export const DC_SUMMARY = 'A data-centre edge firewall. Zones: untrust (internet, 203.0.113.0/24), dmz (web tier, 10.20.10.0/24), app (app tier, 10.20.20.0/24), db (database tier, 10.20.30.0/24) and mgmt (management, 10.20.99.0/24). Web server web1 is published at 203.0.113.10 on 443. Traffic flows web to app to database, and two zone pairs end in an explicit deny that logs. The jump host is 10.20.99.10, the monitoring host 10.20.99.20 and the backup server 10.20.99.30.';

const guard = (want, name, sourceIp, destIp, destPort, others) => ({ name: `baseline: ${name}`, role: 'guard', want, sourceIp, destIp, protocol: 'tcp', destPort, others });

/** What the base config does between every pair of zones; a change must not move any of it. */
export const DC_GUARDS = [
  guard('block', 'internet host to web1 on ssh', '192.0.2.66', '10.20.10.11', 22),
  guard('block', 'internet host to app1 on ssh', '192.0.2.66', '10.20.20.21', 22),
  guard('block', 'internet host to the database on 5432', '192.0.2.66', '10.20.30.31', 5432),
  guard('block', 'internet host to the jump host on ssh', '192.0.2.66', '10.20.99.10', 22),
  guard('block', 'web1 to an internet host on 443', '10.20.10.11', '192.0.2.66', 443),
  guard('block', 'web-tier host to an app-tier host on ssh', '10.20.10.200', '10.20.20.200', 22),
  guard('block', 'web1 to the database on 5432', '10.20.10.11', '10.20.30.31', 5432),
  guard('block', 'web1 to the jump host on ssh', '10.20.10.11', '10.20.99.10', 22),
  guard('block', 'app-tier host to an internet host on 443', '10.20.20.200', '192.0.2.66', 443),
  guard('block', 'app1 to web1 on ssh', '10.20.20.21', '10.20.10.11', 22),
  guard('block', 'app-tier host to a database-tier host on ssh', '10.20.20.200', '10.20.30.200', 22),
  guard('block', 'app1 to the jump host on ssh', '10.20.20.21', '10.20.99.10', 22),
  guard('block', 'database to an internet host on 443', '10.20.30.31', '192.0.2.66', 443),
  guard('block', 'database to web1 on ssh', '10.20.30.31', '10.20.10.11', 22),
  guard('block', 'database to app1 on ssh', '10.20.30.31', '10.20.20.21', 22),
  guard('block', 'database to the jump host on ssh', '10.20.30.31', '10.20.99.10', 22),
  guard('block', 'monitoring host to an internet host on 443', '10.20.99.20', '192.0.2.66', 443),
  guard('block', 'unlisted management host to web1 on ssh', '10.20.99.200', '10.20.10.11', 22),
  // Base lets all of management into the app tier: this pair has nothing blocked to sample,
  // and dc-04 removes that access, so no udp or ping result holds both before and after.
  guard('allow', 'monitoring host to app1 metrics on 9100', '10.20.99.20', '10.20.20.21', 9100, null),
  guard('block', 'unlisted management host to the database on 5432', '10.20.99.200', '10.20.30.31', 5432),
];
