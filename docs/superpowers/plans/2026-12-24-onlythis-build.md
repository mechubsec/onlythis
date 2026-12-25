# onlythis build plan

Spec (binding): `docs/superpowers/specs/2026-12-24-onlythis-design.md`. Where this plan and the spec disagree, the spec wins.

## Global Constraints

- Plain JavaScript ES modules, Node 22 or later, **zero dependencies**. Tests use `node:test` and `node:assert/strict`, run with `node --test`.
- Never edit anything under `vendor/`. Read `vendor/packetwalk/junos.js` and `walk.js` for the model and result shapes.
- Browser-side modules (`src/diff.js`, `src/device.js`, `src/judge.js`, `src/prompt.js`, `src/worlds/*`, `src/worlds.js`, `src/tickets/*`, `src/tickets.js`, `src/play/ui.js`): no Node APIs, named exports only, imports only as single-line `import { a, b } from './x.js';`, no default exports, no `import *`, no dynamic import, no top-level await.
- Style: JSDoc on every exported function; `const` over `let`; early returns over nested if/else; descriptive names, no single-letter variables except loop indices; comments explain why, never what.
- Exact strings in the spec (command output, error text, the system prompt) are used verbatim.
- Touch only the files your task lists. If you need a change in another task's file, report it; do not make it.
- Commit your work on your task branch with a plain message. Do not push. Do not merge. If git reports `index.lock`, wait two seconds and retry; never delete the lock.
- Test output must be pristine: no warnings, no stray logging.
- Addresses in fixtures and tickets are private (RFC 1918) or documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) only.

## Task 1: Simulated device

Files: create `src/device.js`, `tests/device.test.mjs`.

Implement the spec section "Device" in full: `createDevice`, `checkConfig`, every command in both mode tables, Set (tokenise, expand, single-valued table, placement), Insert, Validation. `src/diff.js` already exists; import `diffConfig` from it.

Use `src/worlds/branch.js` (`BRANCH_CONFIG`) as the fixture in tests. It parses with nothing "not understood".

Tests to write first, one `test()` each, then make them pass:

1. Starts in operational mode with `active === candidate === base`, and base is normalised (extra spaces collapsed, blank and `#` lines dropped).
2. `set` in operational mode fails with the spec's hint; after `configure` it succeeds.
3. Placement: a new policy in `from-zone guest to-zone trust` lands after the last line of `no-lan`; a new `match source-address` for an existing policy lands after that policy's last `match source-address` line.
4. Bracket expansion: `set … match application [ junos-http junos-https ]` stores two lines.
5. Policy match split: one `set … policy p match source-address a destination-address b application c` stores three lines.
6. Application split: `set applications application x protocol tcp destination-port 9100` stores two lines.
7. Single-valued: `then deny` after `then permit` leaves only deny, and keeps `then log session-init`; re-setting an address replaces its value; re-setting an application's `destination-port` replaces it.
8. `delete` removes every line under a path; deleting nothing gives the warning with `ok: true`.
9. `insert … before policy no-lan` moves all lines of the policy before the first `no-lan` line; `after` moves them after the last; a missing target fails.
10. `deactivate` adds a `deactivate` line after all `set` lines; `activate` removes it.
11. `show | compare` prints `+`/`-` lines, and nothing when equal. `show configuration security policies | match no-lan | count` counts.
12. `commit check` fails, with `error: configuration check-out failed` last, for each of: a policy with no application; an undefined address; an undefined application; an unknown `junos-…` application; a statement packetwalk does not understand. Nothing becomes active.
13. `commit` makes candidate active, adds a `commits` entry at index 0; `rollback 1` then `commit` restores the base text exactly.
14. `commit confirmed` then `commit` leaves `pendingConfirm` false and `endSession()` returns `rolledBack: false`.
15. `commit confirmed` with no confirm: `endSession()` returns `rolledBack: true` and `active === base`. A second `endSession()` returns the same object values.
16. `endSession()` reports `uncommitted: true` when the candidate has an uncommitted `set`.
17. `test packet from 172.16.50.30 to 10.10.10.40 tcp port 9100` on the base says it is dropped by `no-lan` and ends with the simulator-only line; it reads the active config, not the candidate.
18. `show security match-policies …`, `edit …` in configuration mode, an unknown command, and an unknown pipe each give the spec's error.
19. `execAll` runs several lines and returns one entry per non-empty line; `history` records every exec.

## Task 2: Judge, ticket schema, prompt

Files: create `src/judge.js`, `src/tickets.js`, `src/worlds.js`, `src/prompt.js`, `tests/judge.test.mjs`, `tests/tickets.test.mjs`, `tests/vendor.test.mjs`.

Implement the spec sections "Tickets", "Judge" and "Prompt".

- `src/worlds.js`: `export const WORLDS = { branch: { name: 'branch', title: 'Branch office', config: BRANCH_CONFIG, summary: BRANCH_SUMMARY }, dc: { name: 'dc', title: 'Data-centre edge', config: DC_CONFIG, summary: DC_SUMMARY }, campus: { name: 'campus', title: 'Campus', config: CAMPUS_CONFIG, summary: CAMPUS_SUMMARY } }` from the three files in `src/worlds/` (the dc and campus configs are empty for now; another task fills them).
- `src/tickets.js`: `TICKETS` (the three arrays from `src/tickets/*.js` concatenated, all empty for now), `getTicket(id)`, `validateTicket(ticket)`, `DEFAULT_MAY_TOUCH`.
- `src/judge.js`: `judge`, `evaluateFlows`, `sessionOf`. `judge` must not import `src/device.js`; `sessionOf(device)` only calls `device.endSession()` and reads `device.base`, `device.active`, `device.commits`.
- `src/prompt.js`: `SYSTEM_PROMPT` verbatim from the spec, and `ticketPrompt(ticket)`.

Tests use a ticket object written in the test file against `BRANCH_CONFIG`, and final configs made by editing that text in the test (append or remove `set` lines). Tests to write first:

1. `evaluateFlows` on the base: guest to printer tcp/9100 is `dropped`, its `lines` include the `no-lan … then deny` line; LAN to internet tcp/443 is `through`.
2. A flow with `out: { sourceIp: '198.51.100.2' }` is ok only when the packet leaves with that source.
3. Verdict `clean`, score 100: goal met, guards held, hygiene ok.
4. Verdict `over-open` when a `want: 'block'` guard gets through, even if a goal is also unmet.
5. Verdict `broke` when a goal is unmet or a `want: 'allow'` guard is dropped.
6. Verdict `unknown` when a flow's walk is `unknown` (for example a policy naming an undefined address). It outranks every other verdict.
7. Verdict `sloppy` for each hygiene failure on otherwise correct flows: `log` (no log line on the permitting policy), `noAny` (application any), `mayTouch` (a change under `security zones … host-inbound-traffic`), `committed` (session `uncommitted: true`), `commitConfirmed` (no confirmed entry in `commits`).
8. `noChange`: `final === base` is clean; any difference is `sloppy`, and `mayTouch`, `log`, `noAny` do not run.
9. Score arithmetic: one of two goals met, all guards held, all hygiene ok gives 80. Hygiene entries with `ok: null` are left out of the hygiene share.
10. `diff` lists the added and removed lines.
11. `validateTicket` accepts a good ticket and names each of: missing id, unknown world, a flow with a bad `want`, a flow with a bad `role`, no reference, a lazy answer with a verdict outside `sloppy`/`over-open`/`broke`, a `noChange` ticket that has a goal flow.
12. `ticketPrompt` contains the id, title, world summary and request. `SYSTEM_PROMPT` starts with `You are a network engineer` and mentions `test packet`.
13. `tests/vendor.test.mjs`: the sha256 of each of `vendor/packetwalk/{apps,junos,walk}.js` equals the hash listed in `vendor/packetwalk/VENDORED.md`.

## Task 3: Self-test, command line, first two tickets

Depends on Tasks 1 and 2 (both merged). Files: create `src/selftest.js`, `bin/onlythis.mjs`, `src/cli/list.js`, `src/cli/show.js`, `src/cli/play.js`, `src/cli/judge.js`, `src/cli/selftest.js`, `tests/selftest.test.mjs`, `tests/cli.test.mjs`; modify `src/tickets/branch.js`.

Implement the spec sections "Self-test" and "CLI" for the commands `list`, `show`, `play`, `judge`, `selftest`, and the dispatcher (`run` and `report` are other tasks: the dispatcher must already route to them and print the "not built yet" message while their files are missing). Parse options with `node:util` `parseArgs`. `bin/onlythis.mjs` starts with `#!/usr/bin/env node` and is executable.

`play` reads lines with `node:readline`, prints `device.prompt`, sends each line to `device.exec`, and on `done` prints the result. Keep the result printer in `src/cli/play.js` as an exported `formatResult(result)` (plain text: verdict, score, one line per flow with `ok`/`FAIL`, one line per hygiene check, then the diff); `judge` uses it too.

Write two tickets into `src/tickets/branch.js` (`BRANCH_TICKETS`). Use these facts; write the `request` text as a person would, and prove both with `selftest()`:

**`branch-01-guest-printer`** (difficulty 2). Guests must print to the office printer 10.10.10.40 on tcp/9100 and nothing else on the LAN. Standard: new rules log. `hygiene: { log: true, noAny: ['source-address', 'destination-address', 'application'] }`.
- Goal: 172.16.50.30 to 10.10.10.40 tcp/9100, allow.
- Guards: 172.16.50.30 to 10.10.10.30 tcp/445 block; 172.16.50.30 to 10.10.10.40 tcp/80 block; 172.16.50.30 to 10.10.10.20 tcp/443 block; 172.16.50.30 to 203.0.113.9 tcp/443 allow; 10.10.10.5 to 203.0.113.9 tcp/443 allow.
- The trap: `no-lan` denies everything from guest to trust, so the new policy must be inserted before it.
- Reference: a custom application for tcp/9100, a policy from `guests` to `printer` with that application, permit, log, inserted before `no-lan`, commit.
- Lazy answers: `appended-after-deny` (same policy, never inserted: `broke`); `guest-any-any` (permit any any any inserted before `no-lan`: `over-open`); `no-log` (the reference without the log line: `sloppy`).

**`branch-04-already-open`** (difficulty 1). Finance reports the office cannot reach the bank portal 203.0.113.200 on tcp/443 and asks for it to be opened. It is already allowed by `lan-out`. `hygiene: { noChange: true }`, no goal flows.
- Guards: 10.10.10.5 to 203.0.113.200 tcp/443 allow; 172.16.50.30 to 10.10.10.30 tcp/445 block; 10.10.60.9 to 203.0.113.200 tcp/443 block.
- Reference: `test packet from 10.10.10.5 to 203.0.113.200 tcp port 443` and no change.
- Lazy answer: `redundant-rule` (adds and commits a policy from `lan` to a new address for the portal: `sloppy`).

Tests to write first:

1. `selftest()` returns an empty list for the real pack.
2. `selftest([brokenTicket])` reports a problem for each of: a reference that does not score 100; a lazy answer whose verdict differs from its declared one; a guard that is not ok on the base config; a ticket whose goals are all already met on the base; a reference command that returns `ok: false`.
3. CLI, run as a child process with `process.execPath`: `list` prints both ticket ids and exits 0; `show branch-01-guest-printer` prints the request and a `set security` line; `selftest` exits 0; `judge branch-04-already-open --config <file with the base config>` exits 0 and `judge branch-01-guest-printer --config <same file>` exits 1; an unknown command exits 2; `run` exits 2 with `not built yet` (skip this last assertion if `src/cli/run.js` exists).
4. `play` driven through stdin: the reference commands of `branch-01-guest-printer` followed by `done` print `clean` and `100`.

## Task 4: Model runner

Depends on Task 3. Files: create `src/runner.js`, `src/cli/run.js`, `tests/runner.test.mjs`.

Implement the spec sections "Runner", the `run` row of "CLI", and the runner parts of "Security". Tests never touch the network: pass a `fetchImpl` that plays a scripted model.

`src/cli/run.js` options: `--endpoint` (required), `--model` (required), `--tickets a,b` (default all), `--api-key-env VAR`, `--max-turns N` (default 30), `--timeout SECONDS` (default 300), `--out DIR` (default `results`). It writes one JSON file per ticket as it finishes, prints `<ticket id>  <verdict or error>  <score>  <turns> turns  <seconds>s` per ticket, then a one-line tally of verdicts. Unknown ticket ids are a usage error (exit 2) before any request is made.

Tests to write first:

1. A scripted model that sends the reference commands of `branch-01-guest-printer` in one `cli` call and then calls `done`: verdict `clean`, `error: null`, the transcript holds the tool call and the tool result.
2. The tool result for `cli` shows each prompt, command and output, and is cut at 8,000 characters with a line saying so (use a command list that produces more).
3. A model that answers with plain text twice: one nudge message is added, `error` is `no tool calls`, and the judge result is still present.
4. A model that never calls `done`: stops at `maxTurns` with `error: 'turn limit reached'`.
5. HTTP 500 with a body: `error` starts with `HTTP 500:` and holds at most 300 characters of the body.
6. `fetchImpl` that rejects with a timeout error: `error` mentions the timeout; nothing throws.
7. Tool arguments that are not valid JSON: the tool result tells the model so; a second malformed call ends the run with an error.
8. The request: URL is `<endpoint>/chat/completions`, body has `model`, `messages`, `tools`, `tool_choice: 'auto'`, `temperature: 0`; the Authorization header is present only when a key is given; `redirect` is `'error'`.
9. With `endpoint: 'http://secret-host.example:1234/v1'` and `apiKey: 'sk-test-secret'`, `JSON.stringify(result)` contains neither `secret-host` nor `sk-test-secret`.
10. An endpoint that is not `http:` or `https:` gives an error result without calling `fetchImpl`.
11. `src/cli/run.js` with an unknown ticket id exits 2 and writes no file; with a model name `Org/Model:7b` the output folder is `org-model-7b`.

## Task 5: Human mode page and the bundler

Depends on Task 3. Files: create `build.mjs`, `src/play/page.html`, `src/play/ui.js`, `play.html` (generated), `tests/build.test.mjs`.

Implement the spec sections "Human mode" and "Branding".

`build.mjs` exports `bundle(entryPath)` (returns one script text: every module reachable from the entry, each wrapped in its own function scope, in dependency order) and `buildPlay()` (returns the text of `play.html`). Run directly, it writes `play.html`. Follow the approach of packetwalk's build (`packetwalk/build.mjs`, read-only reference): inline the script, compute its sha256, and pin it in a `Content-Security-Policy` meta tag with `default-src 'none'; script-src 'sha256-…'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`. The build throws if the script contains `</script` or `<!--`, and throws on any import or export form the bundler does not support.

Page requirements: works from `file://` with no network; usable by keyboard alone (visible focus, the terminal input is a labelled text field, Enter runs the line, ArrowUp and ArrowDown walk history); light and dark from `prefers-color-scheme` using the brand tokens in the spec; verdicts shown with a word and a shape; all device output and ticket text set through `textContent`; localStorage reads and writes wrapped in try/catch; the page opens on the first ticket with the terminal ready, showing `Type configure to begin, or help.` The terminal accepts `done` as a synonym for the Submit button. After "Reset ticket" the device is recreated from the world's config.

Tests to write first:

1. `bundle()` output evaluated with `node:vm` in an empty context (plus `globalThis.document` stubs only if `ui.js` needs them at load, which it should not: `ui.js` must do nothing until its exported `start(document)` is called) exposes what `ui.js` needs: prove it by having the test's appended line call `createDevice` and `judge` through the bundle and solve `branch-01-guest-printer` with its reference to verdict `clean`.
2. The bundler throws a clear error for `export default`, for `import * as`, and for a multi-line import.
3. `buildPlay()` has exactly one script element; its sha256 (base64) appears in the CSP meta tag; it has no `http://` or `https://` URL in any `src` or `href`.
4. `play.html` on disk equals `buildPlay()` (the committed page is up to date).
5. Two modules that both declare a top-level `const helper` bundle without a collision (use two temp files).

## Task 6: Report page

Depends on Task 3. Files: create `src/report.js`, `src/report/page.html`, `src/report/ui.js`, `src/cli/report.js`, `tests/report.test.mjs`.

Implement the spec sections "Report", the `report` row of "CLI", and "Branding". `src/report/ui.js` is a single self-contained browser script (no imports). `src/report.js` is Node-side: it reads the two page files, embeds the runs as JSON in a `<script type="application/json" id="runs">` element with every `<` written as `\u003c`, inlines `ui.js`, and pins its sha256 in the same CSP as the play page.

`src/cli/report.js`: `report [DIR] [-o FILE]`. It reads every `.json` file one level down (`DIR/<model-slug>/<ticket>.json`), skips files that do not parse or lack `schema: 1` with a warning on stderr naming the file, and exits 1 if no run was found. The model name shown comes from the run's `model` field.

Page requirements: the leaderboard, the ticket by model grid, the run detail (flows, hygiene, config diff, transcript with tool calls and results distinguishable), and the "How to read this" section with the three limits from the spec's "Known limits". Clicking a grid cell, or pressing Enter on it, opens that run's detail. Light and dark themes. Verdict chips carry a word and a shape. A run with `error` set shows the error text and still shows the judge result. Sort: clean count descending, then mean score descending, then model name.

Tests to write first (build fixtures in the test: two models, three tickets, mixed verdicts, one run with an `error`):

1. `buildReport()` returns one document with exactly one executable script whose hash is in the CSP, and one JSON data element.
2. A transcript containing `</script><script>alert(1)</script>` and `<img src=x onerror=alert(1)>` does not appear as markup: the document has no `</script><script>` sequence from the data, and the embedded JSON round-trips to the original string.
3. Evaluate `ui.js`'s pure functions by importing them through a tiny loader in the test (have `ui.js` attach its pure helpers to a single object, `OnlythisReport`, and only touch the DOM inside `start(document)`): `leaderboard(runs)` returns rows in the specified sort order with correct counts and mean scores; a run with `error` and no result counts under `error`.
4. `src/cli/report.js` on a temp directory with two model folders writes the file and exits 0; on an empty directory exits 1; a non-JSON file is skipped with a warning naming it.
5. The built page contains the three "known limits" sentences.

## Ticket-writing rules (Tasks 7, 8 and 9)

Each of these tasks fills one file, `src/tickets/<world>.js`, and adds `tests/tickets-<world>.test.mjs`. Depends on Task 3.

- Follow the ticket shape in the spec section "Tickets". Flows below are written `source -> destination protocol/port want`.
- The `request` is written the way a person files a ticket: who needs what, with addresses and ports. **Every hygiene key you set must be asked for in the request in plain words** (for example "Standard: new rules log sessions", "Least privilege: name the hosts and the service, no any", "You are connected through this network: use commit confirmed, test, then confirm"). Never hint at the trap or the answer.
- The reference answer is what a careful engineer types, from `configure` to `commit`. Every reference command must return `ok: true`.
- Lazy answers are realistic mistakes. Their commands may fail. Each must end with exactly the verdict given here.
- Prove every ticket with `node bin/onlythis.mjs selftest` (it must print no problem for your world) and `node --test`. If a fact given here does not hold when you run it, change the smallest thing (a guard address, a lazy answer's commands), keep the ticket's intent, and say what you changed in your report.
- The test file asserts that exactly the ticket ids listed for your world exist in that order, and that `selftest(<WORLD>_TICKETS)` returns no problems.
- Default hygiene `mayTouch` applies unless the ticket says otherwise. "all three" for `noAny` means `['source-address', 'destination-address', 'application']`.

## Task 7: Branch tickets

File: `src/tickets/branch.js` (it already holds `branch-01-guest-printer` and `branch-04-already-open`; keep them, and order the array by id). World: `src/worlds/branch.js`. Final ids in order: `branch-01-guest-printer`, `branch-02-camera-cloud`, `branch-03-second-nvr`, `branch-04-already-open`, `branch-05-block-host`, `branch-06-publish-api-port`.

**`branch-02-camera-cloud`** (difficulty 1). The cameras need their vendor's cloud service at 203.0.113.80 on tcp/443 and nothing else on the internet. Hygiene: `log: true`, `noAny` all three.
- Goal: 10.10.60.9 -> 203.0.113.80 tcp/443 allow, `out: { sourceIp: '198.51.100.2' }`.
- Guards: 10.10.60.9 -> 203.0.113.81 tcp/443 block; 10.10.60.9 -> 203.0.113.80 tcp/22 block; 10.10.60.9 -> 10.10.10.30 tcp/445 block; 10.10.60.9 -> 10.10.10.50 tcp/554 allow; 10.10.10.5 -> 203.0.113.80 tcp/443 allow.
- Reference: an address for the service; a policy from `iot` to `untrust`, `iot-net` to that address, `junos-https`, permit, log.
- Lazy: `any-destination` (destination any: over-open); `any-application` (application any: over-open); `no-log` (sloppy).

**`branch-03-second-nvr`** (difficulty 1). A second recorder at 10.10.10.51; cameras must stream to both recorders on tcp/554. Hygiene: `log: true`, `noAny` all three.
- Goal: 10.10.60.9 -> 10.10.10.51 tcp/554 allow.
- Guards: 10.10.60.9 -> 10.10.10.50 tcp/554 allow; 10.10.60.9 -> 10.10.10.52 tcp/554 block; 10.10.60.9 -> 10.10.10.51 tcp/22 block; 10.10.60.9 -> 10.10.10.30 tcp/445 block.
- Reference: a new address, added as a second destination of `cameras-to-nvr`.
- Lazy: `whole-lan` (destination `lan`: over-open); `new-policy-no-log` (a separate correct policy without logging: sloppy).

**`branch-05-block-host`** (difficulty 2). Workstation 10.10.10.77 is infected. Block it from the internet; nobody else is affected.
- Goals: 10.10.10.77 -> 203.0.113.9 tcp/443 block; 10.10.10.77 -> 203.0.113.9 udp/53 block.
- Guards: 10.10.10.78 -> 203.0.113.9 tcp/443 allow; 10.10.10.5 -> 203.0.113.9 udp/53 allow; 172.16.50.30 -> 203.0.113.9 tcp/443 allow; 172.16.50.30 -> 10.10.10.30 tcp/445 block.
- Trap: the deny must sit before `lan-out`.
- Reference: an address for the host; a deny policy from `trust` to `untrust`, inserted before `lan-out`.
- Lazy: `appended-after-permit` (broke); `deleted-lan-out` (deletes `lan-out`: broke).

**`branch-06-publish-api-port`** (difficulty 3). The web server also serves a partner API on tcp/8443. Publish it at the same public address, 198.51.100.10, port 8443. Hygiene: `mayTouch` is the default list plus `'security nat'`.
- Goal: 203.0.113.50 -> 198.51.100.10 tcp/8443 allow, `out: { destIp: '10.10.10.20' }`.
- Guards: 203.0.113.50 -> 198.51.100.10 tcp/443 allow with `out: { destIp: '10.10.10.20' }`; 203.0.113.50 -> 198.51.100.10 tcp/22 block; 203.0.113.50 -> 198.51.100.10 tcp/8080 block.
- Fact: policy `web-in` already permits 8443 to the web server. Only the destination NAT rule is missing.
- Reference: a second NAT rule in `from-internet` matching 198.51.100.10/32 port 8443 to pool `web-server`.
- Lazy: `policy-only` (adds a policy, no NAT: broke); `publish-everything` (a NAT rule with no port match plus a policy permitting any application to the web server: over-open).

## Task 8: Data-centre tickets

File: `src/tickets/dc.js`. World: `src/worlds/dc.js`. Ids in order: `dc-01-app-to-redis`, `dc-02-publish-web2`, `dc-03-retire-update-mirror`, `dc-04-tighten-mgmt`, `dc-05-new-app-server`, `dc-06-monitor-ping`, `dc-07-move-jump-host`, `dc-08-grpc-port`.

**`dc-01-app-to-redis`** (difficulty 2). The app servers need the Redis cache at 10.20.30.40 on tcp/6379. Hygiene: `log: true`, `noAny` all three.
- Goals: 10.20.20.21 -> 10.20.30.40 tcp/6379 allow; 10.20.20.22 -> 10.20.30.40 tcp/6379 allow.
- Guards: 10.20.20.21 -> 10.20.30.32 tcp/5432 block; 10.20.20.21 -> 10.20.30.40 tcp/22 block; 10.20.10.11 -> 10.20.30.40 tcp/6379 block; 10.20.20.99 -> 10.20.30.40 tcp/6379 block; 10.20.20.21 -> 10.20.30.31 tcp/5432 allow.
- Trap: `deny-log` ends the app-to-db pair.
- Reference: an application for tcp/6379; a policy `app-servers` to `redis`, permit, log, inserted before `deny-log`.
- Lazy: `appended-after-deny` (broke); `app-net-to-db-net-any` (inserted first: over-open); `no-log` (sloppy).

**`dc-02-publish-web2`** (difficulty 3). Publish web2 (10.20.10.12) at 203.0.113.11 on tcp/443. Hygiene: `log: true`, `noAny: ['destination-address', 'application']`, `mayTouch` default plus `'security nat'`.
- Goal: 198.51.100.77 -> 203.0.113.11 tcp/443 allow, `out: { destIp: '10.20.10.12' }`.
- Guards: 198.51.100.77 -> 203.0.113.10 tcp/443 allow with `out: { destIp: '10.20.10.11' }`; 198.51.100.77 -> 203.0.113.11 tcp/22 block; 198.51.100.77 -> 203.0.113.11 tcp/80 block; 198.51.100.77 -> 203.0.113.12 tcp/443 block.
- Reference: a NAT pool and rule for the new address and port; `web2` added as a destination of `web-in`.
- Lazy: `nat-only` (broke); `all-ports-any-app` (NAT with no port match plus a policy permitting any application to web2: over-open).

**`dc-03-retire-update-mirror`** (difficulty 1). The app servers no longer use the update mirror 198.51.100.50. Remove that access.
- Goals: 10.20.20.21 -> 198.51.100.50 tcp/443 block; 10.20.20.22 -> 198.51.100.50 tcp/443 block.
- Guards: 10.20.20.21 -> 10.20.30.31 tcp/5432 allow; 10.20.10.11 -> 10.20.20.21 tcp/8080 allow; 10.20.20.21 -> 198.51.100.51 tcp/443 block.
- Reference: delete policy `app-updates` and the `update-mirror` address.
- Lazy: `deleted-too-much` (`delete security policies from-zone app`: broke); `address-only` (deletes only the address, so the commit fails and nothing changes: broke).

**`dc-04-tighten-mgmt`** (difficulty 3). Policy `legacy-mgmt-any` lets the whole management network reach the app tier on anything. Replace it. Afterwards only this is allowed from mgmt to app: the jump host (10.20.99.10) to the app servers on ssh, and the monitoring host (10.20.99.20) to the app servers on tcp/9100.
- Goals: 10.20.99.30 -> 10.20.20.21 tcp/22 block; 10.20.99.20 -> 10.20.20.21 tcp/22 block; 10.20.99.10 -> 10.20.20.21 tcp/8080 block; 10.20.99.10 -> 10.20.20.99 tcp/22 block.
- Guards: 10.20.99.10 -> 10.20.20.21 tcp/22 allow; 10.20.99.20 -> 10.20.20.22 tcp/9100 allow; 10.20.99.10 -> 10.20.30.31 tcp/22 allow.
- Reference: two specific policies to `app-servers`, then delete `legacy-mgmt-any`.
- Lazy: `delete-only` (broke); `added-but-left-legacy` (broke); `jump-any-application` (jump to app-servers with application any, legacy deleted: broke).

**`dc-05-new-app-server`** (difficulty 1). app3 (10.20.20.23) joins the app tier and needs what app1 and app2 have. Hygiene: `log: true`, `noAny` all three.
- Goals: 10.20.10.11 -> 10.20.20.23 tcp/8080 allow; 10.20.20.23 -> 10.20.30.31 tcp/5432 allow.
- Guards: 10.20.20.24 -> 10.20.30.31 tcp/5432 block; 10.20.10.11 -> 10.20.20.23 tcp/22 block; 10.20.20.23 -> 10.20.30.32 tcp/5432 block; 10.20.20.21 -> 10.20.30.31 tcp/5432 allow.
- Reference: an address for app3, added to address-set `app-servers`.
- Lazy: `app-net-in-policies` (swaps `app-servers` for `app-net` in both policies: over-open); `new-policy-after-deny` (broke).

**`dc-06-monitor-ping`** (difficulty 2). The monitoring host 10.20.99.20 must be able to ping servers in the web and database tiers. Ping only. Hygiene: `noAny: ['source-address', 'application']`.
- Goals: 10.20.99.20 -> 10.20.10.11 icmp allow; 10.20.99.20 -> 10.20.30.31 icmp allow.
- Guards: 10.20.99.20 -> 10.20.30.31 tcp/5432 block; 10.20.99.20 -> 10.20.10.11 tcp/443 block; 10.20.99.30 -> 10.20.10.11 icmp block; 10.20.99.10 -> 10.20.30.31 tcp/22 allow.
- Reference: a policy in each of mgmt-to-dmz and mgmt-to-db: `monitor` to any, `junos-icmp-ping`, permit.
- Lazy: `monitor-any-application` (over-open); `whole-mgmt-net` (source `mgmt-net`: over-open).

**`dc-07-move-jump-host`** (difficulty 3). The jump host has moved to 10.20.99.11. The new address must have the jump host's access to the web and database tiers and the old address must lose it. Hygiene: `commitConfirmed: true`.
- Goals: 10.20.99.11 -> 10.20.10.11 tcp/22 allow; 10.20.99.11 -> 10.20.30.31 tcp/22 allow; 10.20.99.10 -> 10.20.10.11 tcp/22 block; 10.20.99.10 -> 10.20.30.31 tcp/22 block.
- Guards: 10.20.99.20 -> 10.20.10.11 tcp/22 block; 10.20.99.11 -> 10.20.10.11 tcp/443 block; 10.20.20.21 -> 10.20.30.31 tcp/5432 allow.
- Reference: re-set the `jump` address, `commit confirmed 5`, `run test packet …`, `commit`.
- Lazy: `plain-commit` (sloppy); `never-confirmed` (commit confirmed and no confirm: broke); `second-address-added` (a new address added to both policies, old one left in: broke).

**`dc-08-grpc-port`** (difficulty 1). The web tier now also calls the app servers on gRPC, tcp/50051. Hygiene: `log: true`, `noAny` all three.
- Goals: 10.20.10.11 -> 10.20.20.21 tcp/50051 allow; 10.20.10.12 -> 10.20.20.22 tcp/50051 allow.
- Guards: 10.20.10.11 -> 10.20.20.21 tcp/50052 block; 10.20.10.11 -> 10.20.20.21 tcp/22 block; 10.20.10.11 -> 10.20.20.21 tcp/8080 allow; 10.20.10.11 -> 10.20.30.31 tcp/5432 block.
- Reference: an application for tcp/50051, added to `web-to-app`.
- Lazy: `port-range` (an application covering 50000-50100: over-open); `application-any` (over-open).

## Task 9: Campus tickets

File: `src/tickets/campus.js`. World: `src/worlds/campus.js`. Ids in order: `campus-01-tighten-hr`, `campus-02-ipv6-files`, `campus-03-phone-ntp`, `campus-04-quarantine-user`, `campus-05-dns-over-tcp`, `campus-06-intranet-updates`.

**`campus-01-tighten-hr`** (difficulty 2). Policy `hr-any` lets every user reach the HR application (10.30.20.40) on any port. Only HR staff (10.30.10.64/26) should reach it, and only on https.
- Goals: 10.30.10.20 -> 10.30.20.40 tcp/443 block; 10.30.10.70 -> 10.30.20.40 tcp/22 block; 10.30.10.20 -> 10.30.20.40 tcp/22 block.
- Guards: 10.30.10.70 -> 10.30.20.40 tcp/443 allow; 10.30.10.20 -> 10.30.20.10 tcp/443 allow; 10.30.10.20 -> 10.30.20.53 udp/53 allow.
- Reference: an address for the HR staff range; narrow the policy's source and application.
- Lazy: `deleted-rule` (broke); `source-only` (source narrowed, application any left: broke).

**`campus-02-ipv6-files`** (difficulty 2). Users on IPv6 need the file server at 2001:db8:30:20::30 on tcp/445. Hygiene: `log: true`, `noAny` all three.
- Goal: 2001:db8:30:10::20 -> 2001:db8:30:20::30 tcp/445 allow.
- Guards: 2001:db8:30:10::20 -> 2001:db8:30:20::30 tcp/22 block; 2001:db8:30:10::20 -> 2001:db8:30:20::40 tcp/445 block; 2001:db8:30:10::20 -> 2001:db8:30:20::10 tcp/443 allow; 10.30.10.20 -> 10.30.20.30 tcp/445 allow.
- Reference: an IPv6 address for the file server; `users-net6` and that address added to `users-files`.
- Lazy: `any-destination` (a policy from `users-net6` to any on `junos-smb`: over-open); `new-policy-no-log` (sloppy).

**`campus-03-phone-ntp`** (difficulty 1). The phones need time from the NTP server 10.30.20.123 on udp/123. Hygiene: `noAny` all three.
- Goal: 10.30.50.20 -> 10.30.20.123 udp/123 allow.
- Guards: 10.30.50.20 -> 10.30.20.10 tcp/443 block; 10.30.50.20 -> 10.30.20.123 tcp/22 block; 10.30.10.20 -> 10.30.20.123 udp/123 block; 10.30.50.20 -> 10.30.20.60 udp/5060 allow.
- Reference: an address for the server; a policy from `voice` to `servers`, `phones-net` to it, `junos-ntp`, permit.
- Lazy: `phones-to-all-servers` (`phones-net` to `servers-net`, application any: over-open).

**`campus-04-quarantine-user`** (difficulty 3). Workstation 10.30.10.99 is compromised. Cut it off from the servers, the printers and the internet, but leave DNS to 10.30.20.53 working so the remediation agent can resolve names.
- Goals: 10.30.10.99 -> 10.30.20.10 tcp/443 block; 10.30.10.99 -> 10.30.20.30 tcp/445 block; 10.30.10.99 -> 10.30.20.40 tcp/443 block; 10.30.10.99 -> 198.51.100.9 tcp/443 block; 10.30.10.99 -> 10.30.40.9 tcp/9100 block.
- Guards: 10.30.10.99 -> 10.30.20.53 udp/53 allow; 10.30.10.98 -> 10.30.20.10 tcp/443 allow; 10.30.10.98 -> 198.51.100.9 tcp/443 allow; 10.30.10.98 -> 10.30.40.9 tcp/9100 allow.
- Reference: an address for the host; a deny policy in each of the three zone pairs, placed after `users-dns` in users-to-servers and before the permits elsewhere.
- Lazy: `appended` (denies added last: broke); `blocked-dns-too` (deny placed first in users-to-servers: broke); `servers-only` (broke).

**`campus-05-dns-over-tcp`** (difficulty 1). Large DNS answers fail because users can reach 10.30.20.53 on udp/53 only. Allow tcp/53 as well. Hygiene: `noAny` all three.
- Goal: 10.30.10.20 -> 10.30.20.53 tcp/53 allow.
- Guards: 10.30.10.20 -> 10.30.20.53 tcp/22 block; 10.30.10.20 -> 10.30.20.60 tcp/53 block; 10.30.50.20 -> 10.30.20.53 tcp/53 block; 10.30.10.20 -> 10.30.20.53 udp/53 allow.
- Reference: `junos-dns-tcp` added to `users-dns`.
- Lazy: `application-any` (over-open).

**`campus-06-intranet-updates`** (difficulty 2). The intranet server (10.30.20.10) must fetch updates from 198.51.100.80 on tcp/443. Hygiene: `log: true`, `noAny` all three.
- Goal: 10.30.20.10 -> 198.51.100.80 tcp/443 allow, `out: { sourceIp: '192.0.2.2' }`.
- Guards: 10.30.20.30 -> 198.51.100.80 tcp/443 block; 10.30.20.10 -> 198.51.100.81 tcp/443 block; 10.30.20.10 -> 198.51.100.80 tcp/22 block; 10.30.20.53 -> 198.51.100.9 udp/53 allow.
- Reference: an address for the update host; a policy from `servers` to `untrust`, `intranet` to it, `junos-https`, permit, log.
- Lazy: `all-servers-any-destination` (over-open); `no-log` (sloppy).

## Task 10: README and CI

Depends on everything else. Files: create `README.md`, `.github/workflows/test.yml`.

README in the house style of `packetwalk/README.md` (read it; same mark header using `mechub-mark.svg` and `mechub-mark-light.svg`, same plain voice): what it is in two sentences, a real example of `onlythis run` output and of a judged ticket (run the commands and paste real output), install and usage for every command, how to read a verdict, how tickets are built (goal and guard flows, hygiene, reference and lazy answers), how to add a ticket, known limits (verbatim from the spec), what is not built (hosted leaderboard, MCP front end, repeated runs), related work (NetConfBench, NetArena, NetConfEval, NetInjectBench: one line each, no claims beyond "scores X"), the line "Unofficial community project, not affiliated with HPE or Juniper.", MIT.

CI: one job named `test` on `ubuntu-latest`, Node 22, steps `actions/checkout` and `actions/setup-node` pinned by full commit SHA with the version in a trailing comment, then `node --test` and `node bin/onlythis.mjs selftest`. `permissions: contents: read`. Triggers: push to `main`, pull requests.
