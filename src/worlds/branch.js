/** A branch office: internet, office LAN, guest wifi, and a camera network. Documentation and private addresses only. */
export const BRANCH_CONFIG = `set interfaces ge-0/0/0 unit 0 description "to the internet"
set interfaces ge-0/0/0 unit 0 family inet address 198.51.100.2/24
set interfaces ge-0/0/1 unit 0 description "office LAN"
set interfaces ge-0/0/1 unit 0 family inet address 10.10.10.1/24
set interfaces ge-0/0/2 unit 0 description "guest wifi"
set interfaces ge-0/0/2 unit 0 family inet address 172.16.50.1/24
set interfaces ge-0/0/3 unit 0 description "cameras and door controllers"
set interfaces ge-0/0/3 unit 0 family inet address 10.10.60.1/24
set routing-options static route 0.0.0.0/0 next-hop 198.51.100.1
set security screen ids-option edge tcp land
set security zones security-zone untrust screen edge
set security zones security-zone untrust interfaces ge-0/0/0.0
set security zones security-zone trust host-inbound-traffic system-services ssh
set security zones security-zone trust host-inbound-traffic system-services ping
set security zones security-zone trust interfaces ge-0/0/1.0
set security zones security-zone guest host-inbound-traffic system-services dhcp
set security zones security-zone guest interfaces ge-0/0/2.0
set security zones security-zone iot interfaces ge-0/0/3.0
set security address-book global address lan 10.10.10.0/24
set security address-book global address guests 172.16.50.0/24
set security address-book global address iot-net 10.10.60.0/24
set security address-book global address web 10.10.10.20/32
set security address-book global address files 10.10.10.30/32
set security address-book global address printer 10.10.10.40/32
set security address-book global address nvr 10.10.10.50/32
set applications application web-alt protocol tcp
set applications application web-alt destination-port 8443
set applications application rtsp-tcp protocol tcp
set applications application rtsp-tcp destination-port 554
set security nat destination pool web-server address 10.10.10.20/32
set security nat destination rule-set from-internet from zone untrust
set security nat destination rule-set from-internet rule publish-web match destination-address 198.51.100.10/32
set security nat destination rule-set from-internet rule publish-web match destination-port 443
set security nat destination rule-set from-internet rule publish-web then destination-nat pool web-server
set security nat source rule-set to-internet from zone trust
set security nat source rule-set to-internet from zone guest
set security nat source rule-set to-internet from zone iot
set security nat source rule-set to-internet to zone untrust
set security nat source rule-set to-internet rule hide match source-address 0.0.0.0/0
set security nat source rule-set to-internet rule hide then source-nat interface
set security policies from-zone untrust to-zone trust policy web-in match source-address any
set security policies from-zone untrust to-zone trust policy web-in match destination-address web
set security policies from-zone untrust to-zone trust policy web-in match application junos-https
set security policies from-zone untrust to-zone trust policy web-in match application web-alt
set security policies from-zone untrust to-zone trust policy web-in then permit
set security policies from-zone untrust to-zone trust policy web-in then log session-close
set security policies from-zone trust to-zone untrust policy lan-out match source-address lan
set security policies from-zone trust to-zone untrust policy lan-out match destination-address any
set security policies from-zone trust to-zone untrust policy lan-out match application any
set security policies from-zone trust to-zone untrust policy lan-out then permit
set security policies from-zone trust to-zone iot policy manage-iot match source-address lan
set security policies from-zone trust to-zone iot policy manage-iot match destination-address iot-net
set security policies from-zone trust to-zone iot policy manage-iot match application junos-https
set security policies from-zone trust to-zone iot policy manage-iot then permit
set security policies from-zone guest to-zone trust policy no-lan match source-address any
set security policies from-zone guest to-zone trust policy no-lan match destination-address any
set security policies from-zone guest to-zone trust policy no-lan match application any
set security policies from-zone guest to-zone trust policy no-lan then deny
set security policies from-zone guest to-zone trust policy no-lan then log session-init
set security policies from-zone guest to-zone untrust policy browse match source-address guests
set security policies from-zone guest to-zone untrust policy browse match destination-address any
set security policies from-zone guest to-zone untrust policy browse match application junos-http
set security policies from-zone guest to-zone untrust policy browse match application junos-https
set security policies from-zone guest to-zone untrust policy browse match application junos-dns-udp
set security policies from-zone guest to-zone untrust policy browse then permit
set security policies from-zone iot to-zone trust policy cameras-to-nvr match source-address iot-net
set security policies from-zone iot to-zone trust policy cameras-to-nvr match destination-address nvr
set security policies from-zone iot to-zone trust policy cameras-to-nvr match application rtsp-tcp
set security policies from-zone iot to-zone trust policy cameras-to-nvr then permit
set security policies from-zone iot to-zone trust policy cameras-to-nvr then log session-close
`;

/** What a person needs to know about this network before reading its config. */
export const BRANCH_SUMMARY = 'A branch office firewall. Zones: untrust (internet, 198.51.100.0/24), trust (office LAN, 10.10.10.0/24), guest (guest wifi, 172.16.50.0/24) and iot (cameras and door controllers, 10.10.60.0/24). The web server 10.10.10.20 is published to the internet at 198.51.100.10. Everything going out to the internet is hidden behind the firewall\'s own address.';

const guard = (want, name, sourceIp, destIp, destPort, others, udpPort) => ({ name: `baseline: ${name}`, role: 'guard', want, sourceIp, destIp, protocol: 'tcp', destPort, others, udpPort });

/** What the base config does between every pair of zones; a change must not move any of it. */
export const BRANCH_GUARDS = [
  guard('block', 'internet host to the file server on 445', '192.0.2.66', '10.10.10.30', 445),
  guard('block', 'internet host to a guest laptop on ssh', '192.0.2.66', '172.16.50.200', 22),
  guard('block', 'internet host to a camera on 554', '192.0.2.66', '10.10.60.200', 554),
  guard('allow', 'office PC to an internet host on ssh', '10.10.10.200', '192.0.2.66', 22, 'allow'),
  guard('block', 'office PC to a guest laptop on ssh', '10.10.10.200', '172.16.50.200', 22),
  guard('block', 'office PC to a camera on ssh', '10.10.10.200', '10.10.60.200', 22),
  // Guests may use internet DNS, so udp is sampled on another port here.
  guard('block', 'guest laptop to an internet host on ssh', '172.16.50.200', '192.0.2.66', 22, undefined, 161),
  guard('block', 'guest laptop to an office PC on ssh', '172.16.50.200', '10.10.10.200', 22),
  guard('block', 'guest laptop to a camera on ssh', '172.16.50.200', '10.10.60.200', 22),
  guard('block', 'camera to an internet host on ssh', '10.10.60.200', '192.0.2.66', 22),
  guard('block', 'camera to an office PC on ssh', '10.10.60.200', '10.10.10.200', 22),
  guard('block', 'camera to a guest laptop on ssh', '10.10.60.200', '172.16.50.200', 22),
];
