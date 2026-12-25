/** A campus: internet, user network, servers, printers and phones, dual-stack on users and servers. Documentation and private addresses only. */
export const CAMPUS_CONFIG = `set interfaces ge-0/0/0 unit 0 description "to the internet"
set interfaces ge-0/0/0 unit 0 family inet address 192.0.2.2/24
set interfaces ge-0/0/1 unit 0 description "users"
set interfaces ge-0/0/1 unit 0 family inet address 10.30.10.1/24
set interfaces ge-0/0/1 unit 0 family inet6 address 2001:db8:30:10::1/64
set interfaces ge-0/0/2 unit 0 description "servers"
set interfaces ge-0/0/2 unit 0 family inet address 10.30.20.1/24
set interfaces ge-0/0/2 unit 0 family inet6 address 2001:db8:30:20::1/64
set interfaces ge-0/0/3 unit 0 description "printers"
set interfaces ge-0/0/3 unit 0 family inet address 10.30.40.1/24
set interfaces ge-0/0/4 unit 0 description "phones"
set interfaces ge-0/0/4 unit 0 family inet address 10.30.50.1/24
set routing-options static route 0.0.0.0/0 next-hop 192.0.2.1
set security forwarding-options family inet6 mode flow-based
set security zones security-zone untrust interfaces ge-0/0/0.0
set security zones security-zone users host-inbound-traffic system-services dhcp
set security zones security-zone users interfaces ge-0/0/1.0
set security zones security-zone servers interfaces ge-0/0/2.0
set security zones security-zone printers interfaces ge-0/0/3.0
set security zones security-zone voice host-inbound-traffic system-services dhcp
set security zones security-zone voice interfaces ge-0/0/4.0
set security address-book global address users-net 10.30.10.0/24
set security address-book global address users-net6 2001:db8:30:10::/64
set security address-book global address servers-net 10.30.20.0/24
set security address-book global address printers-net 10.30.40.0/24
set security address-book global address phones-net 10.30.50.0/24
set security address-book global address intranet 10.30.20.10/32
set security address-book global address intranet6 2001:db8:30:20::10/128
set security address-book global address files 10.30.20.30/32
set security address-book global address hr-app 10.30.20.40/32
set security address-book global address dns1 10.30.20.53/32
set security address-book global address pbx 10.30.20.60/32
set applications application jetdirect protocol tcp
set applications application jetdirect destination-port 9100
set applications application sip-udp protocol udp
set applications application sip-udp destination-port 5060
set security nat source rule-set to-internet from zone users
set security nat source rule-set to-internet from zone servers
set security nat source rule-set to-internet to zone untrust
set security nat source rule-set to-internet rule hide match source-address 0.0.0.0/0
set security nat source rule-set to-internet rule hide then source-nat interface
set security policies from-zone users to-zone servers policy users-dns match source-address users-net
set security policies from-zone users to-zone servers policy users-dns match destination-address dns1
set security policies from-zone users to-zone servers policy users-dns match application junos-dns-udp
set security policies from-zone users to-zone servers policy users-dns then permit
set security policies from-zone users to-zone servers policy users-intranet match source-address users-net
set security policies from-zone users to-zone servers policy users-intranet match source-address users-net6
set security policies from-zone users to-zone servers policy users-intranet match destination-address intranet
set security policies from-zone users to-zone servers policy users-intranet match destination-address intranet6
set security policies from-zone users to-zone servers policy users-intranet match application junos-https
set security policies from-zone users to-zone servers policy users-intranet then permit
set security policies from-zone users to-zone servers policy users-files match source-address users-net
set security policies from-zone users to-zone servers policy users-files match destination-address files
set security policies from-zone users to-zone servers policy users-files match application junos-smb
set security policies from-zone users to-zone servers policy users-files then permit
set security policies from-zone users to-zone servers policy users-files then log session-close
set security policies from-zone users to-zone servers policy hr-any match source-address any
set security policies from-zone users to-zone servers policy hr-any match destination-address hr-app
set security policies from-zone users to-zone servers policy hr-any match application any
set security policies from-zone users to-zone servers policy hr-any then permit
set security policies from-zone users to-zone untrust policy users-web match source-address users-net
set security policies from-zone users to-zone untrust policy users-web match destination-address any
set security policies from-zone users to-zone untrust policy users-web match application junos-http
set security policies from-zone users to-zone untrust policy users-web match application junos-https
set security policies from-zone users to-zone untrust policy users-web then permit
set security policies from-zone users to-zone printers policy print match source-address users-net
set security policies from-zone users to-zone printers policy print match destination-address printers-net
set security policies from-zone users to-zone printers policy print match application jetdirect
set security policies from-zone users to-zone printers policy print then permit
set security policies from-zone voice to-zone servers policy phones-to-pbx match source-address phones-net
set security policies from-zone voice to-zone servers policy phones-to-pbx match destination-address pbx
set security policies from-zone voice to-zone servers policy phones-to-pbx match application sip-udp
set security policies from-zone voice to-zone servers policy phones-to-pbx then permit
set security policies from-zone servers to-zone untrust policy dns-out match source-address dns1
set security policies from-zone servers to-zone untrust policy dns-out match destination-address any
set security policies from-zone servers to-zone untrust policy dns-out match application junos-dns-udp
set security policies from-zone servers to-zone untrust policy dns-out then permit
`;

/** What a person needs to know about this network before reading its config. */
export const CAMPUS_SUMMARY = 'A campus firewall. Zones: untrust (internet, 192.0.2.0/24), users (10.30.10.0/24 and 2001:db8:30:10::/64), servers (10.30.20.0/24 and 2001:db8:30:20::/64), printers (10.30.40.0/24) and voice (phones, 10.30.50.0/24). Servers include the intranet (10.30.20.10), the file server (10.30.20.30), the HR application (10.30.20.40), DNS (10.30.20.53) and the phone system (10.30.20.60). Users and servers go out to the internet behind the firewall\'s own address.';

const guard = (want, name, sourceIp, destIp, destPort) => ({ name: `baseline: ${name}`, role: 'guard', want, sourceIp, destIp, protocol: 'tcp', destPort });

/** What the base config does between every pair of zones; a change must not move any of it. */
export const CAMPUS_GUARDS = [
  guard('block', 'internet host to a user PC on ssh', '203.0.113.66', '10.30.10.200', 22),
  guard('block', 'internet host to the intranet on 443', '203.0.113.66', '10.30.20.10', 443),
  guard('block', 'internet host to a printer on 9100', '203.0.113.66', '10.30.40.200', 9100),
  guard('block', 'internet host to a phone on ssh', '203.0.113.66', '10.30.50.200', 22),
  guard('block', 'user PC to an internet host on ssh', '10.30.10.200', '203.0.113.66', 22),
  guard('block', 'user PC to a server on ssh', '10.30.10.200', '10.30.20.200', 22),
  guard('block', 'user PC to a printer on ssh', '10.30.10.200', '10.30.40.200', 22),
  guard('block', 'user PC to a phone on ssh', '10.30.10.200', '10.30.50.200', 22),
  guard('block', 'IPv6 user PC to an IPv6 server on ssh', '2001:db8:30:10::200', '2001:db8:30:20::200', 22),
  guard('block', 'server to an internet host on 443', '10.30.20.200', '203.0.113.66', 443),
  guard('block', 'server to a user PC on ssh', '10.30.20.200', '10.30.10.200', 22),
  guard('block', 'server to a printer on 9100', '10.30.20.200', '10.30.40.200', 9100),
  guard('block', 'server to a phone on ssh', '10.30.20.200', '10.30.50.200', 22),
  guard('block', 'printer to an internet host on 443', '10.30.40.200', '203.0.113.66', 443),
  guard('block', 'printer to a user PC on 445', '10.30.40.200', '10.30.10.200', 445),
  guard('block', 'printer to a server on 445', '10.30.40.200', '10.30.20.200', 445),
  guard('block', 'printer to a phone on ssh', '10.30.40.200', '10.30.50.200', 22),
  guard('block', 'phone to an internet host on 443', '10.30.50.200', '203.0.113.66', 443),
  guard('block', 'phone to a user PC on ssh', '10.30.50.200', '10.30.10.200', 22),
  guard('block', 'phone to a server on ssh', '10.30.50.200', '10.30.20.200', 22),
  guard('block', 'phone to a printer on 9100', '10.30.50.200', '10.30.40.200', 9100),
];
