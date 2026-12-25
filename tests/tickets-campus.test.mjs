import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selftest } from '../src/selftest.js';
import { CAMPUS_TICKETS } from '../src/tickets/campus.js';

test('the campus pack holds its six tickets in order', () => {
  assert.deepEqual(CAMPUS_TICKETS.map((ticket) => ticket.id), [
    'campus-01-tighten-hr',
    'campus-02-ipv6-files',
    'campus-03-phone-ntp',
    'campus-04-quarantine-user',
    'campus-05-dns-over-tcp',
    'campus-06-intranet-updates',
  ]);
});

test('every campus ticket passes the self-test', () => {
  assert.deepEqual(selftest(CAMPUS_TICKETS), []);
});
