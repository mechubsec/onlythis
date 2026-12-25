import { BRANCH_CONFIG, BRANCH_SUMMARY } from './worlds/branch.js';
import { DC_CONFIG, DC_SUMMARY } from './worlds/dc.js';
import { CAMPUS_CONFIG, CAMPUS_SUMMARY } from './worlds/campus.js';

/** The base networks tickets are set in, by name. */
export const WORLDS = {
  branch: { name: 'branch', title: 'Branch office', config: BRANCH_CONFIG, summary: BRANCH_SUMMARY },
  dc: { name: 'dc', title: 'Data-centre edge', config: DC_CONFIG, summary: DC_SUMMARY },
  campus: { name: 'campus', title: 'Campus', config: CAMPUS_CONFIG, summary: CAMPUS_SUMMARY },
};
