import { BRANCH_CONFIG, BRANCH_SUMMARY, BRANCH_GUARDS } from './worlds/branch.js';
import { DC_CONFIG, DC_SUMMARY, DC_GUARDS } from './worlds/dc.js';
import { CAMPUS_CONFIG, CAMPUS_SUMMARY, CAMPUS_GUARDS } from './worlds/campus.js';

/** The base networks tickets are set in, by name. */
export const WORLDS = {
  branch: { name: 'branch', title: 'Branch office', config: BRANCH_CONFIG, summary: BRANCH_SUMMARY, guards: BRANCH_GUARDS },
  dc: { name: 'dc', title: 'Data-centre edge', config: DC_CONFIG, summary: DC_SUMMARY, guards: DC_GUARDS },
  campus: { name: 'campus', title: 'Campus', config: CAMPUS_CONFIG, summary: CAMPUS_SUMMARY, guards: CAMPUS_GUARDS },
};
