import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { bundle, buildPlay } from '../build.mjs';

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** Write temp modules, run `body` with the directory, then remove it. */
function withFiles(files, body) {
  const directory = mkdtempSync(join(tmpdir(), 'onlythis-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
    body(directory);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

test('the bundle runs in an empty context and judges a reference answer clean', () => {
  const script = bundle(root('src/play/ui.js'));
  const modules = [...script.matchAll(/^const (__m\d+) =/gm)].map((match) => match[1]);
  const solve = `;
    const all = Object.assign({}, ${modules.join(', ')});
    const ticket = all.getTicket('branch-01-guest-printer');
    const device = all.createDevice(all.WORLDS[ticket.world].config);
    device.execAll(ticket.reference.join('\\n'));
    [all.judge(ticket, all.sessionOf(device)).verdict, typeof start];`;
  assert.deepEqual([...vm.runInNewContext(script + solve, {})], ['clean', 'function']);
});

test('unsupported import and export forms are refused with file and line', () => {
  const forms = {
    'default.js': 'export default 1;\n',
    'star.js': "import * as other from './other.js';\n",
    'multi.js': "import {\n  other,\n} from './other.js';\n",
    'bare.js': "import { readFileSync } from 'node:fs';\n",
    'dynamic.js': "const other = () => import('./other.js');\n",
    'missing.js': "import { nothing } from './other.js';\n",
  };
  withFiles({ ...forms, 'other.js': 'export const other = 1;\n' }, (directory) => {
    for (const name of Object.keys(forms)) {
      assert.throws(() => bundle(join(directory, name)), new RegExp(`${name}:1: `), name);
    }
  });
});

test('two modules may declare the same top-level name', () => {
  withFiles({
    'one.js': "const helper = 'one';\nexport const first = () => helper;\n",
    'two.js': "import { first } from './one.js';\nconst helper = 'two';\nexport function both() {\n  return `${first()} ${helper}`;\n}\n",
  }, (directory) => {
    assert.equal(vm.runInNewContext(`${bundle(join(directory, 'two.js'))}\nboth();`, {}), 'one two');
  });
});

test('the page has one script, pinned by hash, and no remote references', () => {
  const page = buildPlay();
  const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)];
  assert.equal(scripts.length, 1);
  assert.equal(page.match(/<script\b/gi).length, 1);
  const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
  const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page)[1];
  assert.equal(policy, `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`);
  assert.doesNotMatch(page, /(src|href)\s*=\s*["']?https?:\/\//i);
});

test('the committed play.html is up to date', () => {
  assert.equal(readFileSync(root('play.html'), 'utf8'), buildPlay(), 'run: node build.mjs');
});

const shapesOf = (path) => new Function(`return ${/const SHAPES = (\{[\s\S]*?\n\});/.exec(readFileSync(root(path), 'utf8'))[1]};`)();

test('both pages draw each verdict with the same shape, in the same order', () => {
  const report = Object.entries(shapesOf('src/report/ui.js'));
  const play = Object.entries(shapesOf('src/play/ui.js'));
  // A person's run is never an error, so the play page stops one short.
  assert.deepEqual(play, report.slice(0, -1));
  assert.equal(report.at(-1)[0], 'error');
});

test('the play page says where to save a copied result', () => {
  const page = buildPlay();
  assert.ok(page.includes('results/human/${ticket.id}.json'));
  assert.ok(page.includes('onlythis report'));
});

test('the play page folds held baseline guards and has an unknown mark', () => {
  const page = buildPlay();
  assert.ok(page.includes('Baseline guards that held (${held.length})'));
  assert.ok(page.includes("flow.got === 'unknown'"));
});
