import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const vendored = (name) => readFileSync(new URL(`../vendor/packetwalk/${name}`, import.meta.url));

test('vendored engine files match the hashes in VENDORED.md', () => {
  const listed = [...vendored('VENDORED.md').toString().matchAll(/^([0-9a-f]{64})\s+(\S+)$/gm)];
  assert.deepEqual(listed.map(([, , name]) => name).sort(), ['apps.js', 'junos.js', 'walk.js']);
  for (const [, hash, name] of listed) assert.equal(createHash('sha256').update(vendored(name)).digest('hex'), hash, name);
});
