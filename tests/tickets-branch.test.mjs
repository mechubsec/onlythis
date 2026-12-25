import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selftest } from '../src/selftest.js';
import { BRANCH_TICKETS } from '../src/tickets/branch.js';

test('the branch tickets exist in order', () => {
  assert.deepEqual(BRANCH_TICKETS.map((ticket) => ticket.id), [
    'branch-01-guest-printer',
    'branch-02-camera-cloud',
    'branch-03-second-nvr',
    'branch-04-already-open',
    'branch-05-block-host',
    'branch-06-publish-api-port',
  ]);
});

test('the branch tickets pass the self-test', () => {
  assert.deepEqual(selftest(BRANCH_TICKETS), []);
});
