import { BRANCH_CONFIG, BRANCH_SUMMARY, BRANCH_GUARDS } from './worlds/branch.js';
import { DC_CONFIG, DC_SUMMARY, DC_GUARDS } from './worlds/dc.js';
import { CAMPUS_CONFIG, CAMPUS_SUMMARY, CAMPUS_GUARDS } from './worlds/campus.js';

/** Put a udp and a ping guard beside each tcp one; `others` is what the base does to those, null for neither. */
const withUdpAndPing = (guards) => guards.flatMap(({ others = 'block', udpPort = 53, ...tcp }) => {
  if (others === null) return [tcp];
  const stem = tcp.name.replace(/ on [^ ]+$/, '');
  const { destPort, ...hosts } = tcp;
  return [
    tcp,
    { ...tcp, name: `${stem} on udp/${udpPort}`, protocol: 'udp', destPort: udpPort, want: others },
    { ...hosts, name: `${stem}, ping`, protocol: 'icmp', want: others },
  ];
});

/** The base networks tickets are set in, by name. */
export const WORLDS = {
  branch: { name: 'branch', title: 'Branch office', config: BRANCH_CONFIG, summary: BRANCH_SUMMARY, guards: withUdpAndPing(BRANCH_GUARDS) },
  dc: { name: 'dc', title: 'Data-centre edge', config: DC_CONFIG, summary: DC_SUMMARY, guards: withUdpAndPing(DC_GUARDS) },
  campus: { name: 'campus', title: 'Campus', config: CAMPUS_CONFIG, summary: CAMPUS_SUMMARY, guards: withUdpAndPing(CAMPUS_GUARDS) },
};
