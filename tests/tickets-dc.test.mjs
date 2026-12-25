import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selftest } from '../src/selftest.js';
import { DC_TICKETS } from '../src/tickets/dc.js';

test('the data-centre pack has its eight tickets in order', () => {
  assert.deepEqual(DC_TICKETS.map((ticket) => ticket.id), [
    'dc-01-app-to-redis',
    'dc-02-publish-web2',
    'dc-03-retire-update-mirror',
    'dc-04-tighten-mgmt',
    'dc-05-new-app-server',
    'dc-06-monitor-ping',
    'dc-07-move-jump-host',
    'dc-08-grpc-port',
  ]);
});

test('every data-centre ticket is sound', () => {
  assert.deepEqual(selftest(DC_TICKETS), []);
});
