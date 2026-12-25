# onlythis: design

Date: 2026-12-24. Status: approved by pick (the owner chose this idea from the pitch page and asked for a one-shot build).

## Intent

A ticket asks for one firewall change. onlythis answers one question about whoever made it, model or person: **did the change open only what the ticket asked for?**

It is a hardware-free test. Each ticket gives a simulated Juniper SRX config and a change request. The solver works through a Junos-style CLI. A deterministic judge then walks named flows through the final config with the packetwalk engine and reports which traffic the firewall now allows.

Why: existing network-agent benchmarks score tool-call sequences or generated config text. An outage or an audit cares about what the firewall allows afterwards. Nothing found in a prior-art search (NetConfBench, NetArena, NetConfEval, NetInjectBench) scores firewall change by exposure, and none runs without a lab.

## Goals

1. One scenario pack of about 20 tickets across three base configs ("worlds").
2. One CLI interpreter used by both models and people, so their scores are comparable.
3. A judge that is deterministic, explains every verdict with the config lines that decided it, and never guesses: "can't tell" is its own verdict.
4. Every ticket ships a reference answer that must score 100 and at least one lazy answer that must fail in a named way. CI runs them all.
5. A runner for any OpenAI-compatible chat endpoint, a human mode (offline page and terminal), and an offline report page with a leaderboard.

## Non-goals

- Fidelity to Junos beyond the statements the tickets touch. No curly-brace output, no `edit`/`up`, no schema.
- Routing protocols, VPN, UTM, HA, logical systems. packetwalk does not walk them.
- Proving that nothing else opened. Guard flows sample the space.
- A hosted leaderboard, an MCP server front end, repeated runs with statistics. Named in the README as not built.

## Anti-goals

- A verdict that says "clean" when the engine could not tell. Unknown must surface as unknown.
- A simulator that silently accepts a statement it does not understand. Commit must fail and say so.
- Any network call other than the model endpoint the user names. Pages are offline with a hash-pinned CSP.
- Results files that contain the endpoint URL or an API key.

## Decisions made by Claude (not by the owner)

- Plain JavaScript ES modules, Node 22+, zero dependencies, `node --test`. Same as packetwalk, so the engine drops in and the pages inline without a build chain.
- packetwalk's engine is vendored unchanged at a pinned commit (`vendor/packetwalk/`), with hashes checked by a test.
- One `cli` tool for models (plus `done`) in place of structured tools, so people and models use the same surface.
- A simulator-only `test packet` command, which checks the committed config. It makes commit confirmed, test, confirm a real workflow.
- Config is stored as an ordered list of `set` lines. A small table says which statements are single-valued.
- Verdict precedence: unknown, over-open, broke, sloppy, clean.
- Results never store the endpoint.
- Name `onlythis`, MIT, mechub branding.

## Layout

```
vendor/packetwalk/{apps.js,junos.js,walk.js,LICENSE,VENDORED.md}   unchanged copies
src/diff.js          diffConfig(): ordered line diff of two config texts (already written)
src/device.js        simulated SRX: CLI interpreter, candidate/active, commit, rollback
src/judge.js         flows + hygiene -> verdict and score
src/prompt.js        SYSTEM_PROMPT, ticketPrompt()
src/worlds/{branch,dc,campus}.js   base configs: export const BRANCH_CONFIG etc.
src/worlds.js        export const WORLDS = { branch: {...}, dc: {...}, campus: {...} }
src/tickets/{branch,dc,campus}.js  export const BRANCH_TICKETS = [...] etc.
src/tickets.js       export const TICKETS, getTicket(id), validateTicket()
src/selftest.js      selftest()
src/runner.js        runTicket(), runAll()
src/report.js        buildReport(); src/report/page.html, src/report/ui.js
src/play/page.html, src/play/ui.js    human mode
src/cli/<command>.js one file per subcommand, each `export async function main(argv)` returning an exit code
bin/onlythis.mjs     dispatcher: loads src/cli/<command>.js
build.mjs            bundle() and buildPlay(); writes play.html
tests/*.test.mjs
```

Browser-side modules are everything the play page bundles: `vendor/packetwalk/*`, `src/diff.js`, `src/device.js`, `src/judge.js`, `src/prompt.js`, `src/worlds/*`, `src/worlds.js`, `src/tickets/*`, `src/tickets.js`, `src/play/ui.js`. **Rules for browser-side modules:** no Node APIs, named exports only (`export function`, `export const`), imports only as single-line `import { a, b } from './x.js';`, no default exports, no `import *`, no dynamic import, no top-level await.

Code style: JSDoc on every exported function, `const` over `let`, early returns, descriptive names (no single-letter variables except loop indices). Comments say why, never what.

## Device (`src/device.js`)

```js
/** Create a simulated SRX whose active config is `baseConfig` (display-set text). */
export function createDevice(baseConfig, { hostname = 'fw' } = {})
/** Validation used by commit. Returns error strings; empty means the config commits. */
export function checkConfig(configText, baseConfigText)
```

`diffConfig(beforeText, afterText)` from `src/diff.js` returns `{ added, removed }` (ordered line diff). The device uses it for `show | compare`, the judge for `diff`.

A device has:

| Member | Meaning |
|---|---|
| `exec(line)` | Run one CLI line. Returns `{ output: string, ok: boolean }`. Never throws on bad input. |
| `execAll(text)` | Run each non-empty line of `text` in order. Returns `[{ command, output, ok }]`. |
| `mode` | `'operational'` or `'configuration'`. Starts operational. |
| `prompt` | `'admin@fw> '` or `'admin@fw# '`. |
| `active`, `candidate` | Config text: lines joined with `\n`, trailing `\n`. `deactivate` lines come after all `set` lines. |
| `base` | The config text the device started with (normalised). |
| `history` | Every exec so far: `[{ command, output, ok }]`. |
| `commits` | Newest first; index 0 is the active config: `[{ config, confirmed: boolean, comment: string|null, kind: 'base'|'commit'|'rollback' }]`. |
| `pendingConfirm` | `true` while a commit confirmed awaits confirmation. |
| `endSession()` | Ends the session. Returns `{ rolledBack, uncommitted }`. `uncommitted` is whether candidate differed from active when called. If a confirm was pending, active and candidate return to the config from before the first unconfirmed commit, and `rolledBack` is true. Calling it again returns the same answer. |

Normalising: trim each line, collapse runs of spaces outside double quotes, drop blank lines and lines starting with `#`. A base line that starts with neither `set ` nor `deactivate ` throws (programmer error in a world file).

### Commands

Operational mode:

| Command | Effect and output |
|---|---|
| `configure`, `configure private`, `configure exclusive`, `edit` | Enter configuration mode. Output `Entering configuration mode`, plus a second line `The configuration has been changed but not committed` when candidate differs from active. |
| `show configuration [path…] [\| display set] [\| match TEXT] [\| count] [\| no-more]` | Active config in set form. `path…` keeps lines whose tokens after `set` start with those tokens. `match` keeps lines containing TEXT (plain substring, quotes stripped). `count` prints `Count: N lines`. |
| `show system commit` | One line per entry of `commits`: index, kind, `confirmed` if so, and the comment in quotes if any. |
| `test packet from A to B (tcp\|udp) port N [source-port M] [ingress IFNAME]`, `test packet from A to B icmp [ingress IFNAME]` | Simulator-only. Walks one packet through the **active** config. Output: line 1 is `result.summary` from packetwalk; then one line per step, two-space indent, stage padded to 8, state padded to 8, text; then each caveat as `note: …`; last line `(simulator-only command; real Junos has no "test packet")`. A packet packetwalk rejects gives `ok: false`, `error: <message>`. |
| `help`, `?` | The command list for the current mode. |
| `exit`, `quit` | `ok: true`, empty output. |
| `show security match-policies …` | `ok: false`, `error: not simulated. Use: test packet from <source-ip> to <destination-ip> <tcp\|udp> port <n>` |
| A line starting with `set`, `delete`, `insert`, `commit`, `rollback`, `deactivate` or `activate` | `ok: false`, `error: '<word>' is a configuration-mode command. Enter configuration mode first: configure` |
| Anything else | `ok: false`, `error: unknown command (simulator). Type help for the commands it understands.` |

Configuration mode:

| Command | Effect and output |
|---|---|
| `set <path…>` | See Set. Empty output. |
| `delete <path…>` | Remove every candidate line whose tokens after `set` start with the path tokens, and every `deactivate` entry under that path. Nothing removed: `ok: true`, `warning: statement not found`. No path: `ok: false`, `error: not simulated. Name the statement to delete.` |
| `insert <path-A…> (before\|after) <keyword> <name>` | Move a named element. See Insert. |
| `deactivate <path…>`, `activate <path…>` | Add or remove a `deactivate <path>` line. The path must match at least one `set` line, otherwise `ok: false`, `error: statement not found`. |
| `show [path…] [\| compare] [\| display set] [\| match TEXT] [\| count]` | Candidate in set form. With `\| compare`: the diff of active to candidate, removed lines as `- <line>` and added lines as `+ <line>` (empty output when equal). |
| `commit check` | Validate the candidate. Success: `configuration check succeeds`. Failure: the errors, one per line, then `error: configuration check-out failed`, `ok: false`. A successful `commit check` also confirms a pending commit confirmed. |
| `commit [confirmed [N]] [comment "TEXT"] [and-quit]` | Validate, then make the candidate active and add a `commits` entry. Plain commit: `commit complete`, and it confirms a pending confirm. `commit confirmed [N]` (default 10): `commit confirmed will be automatically rolled back in N minutes unless confirmed` then `commit complete`; sets `pendingConfirm`. The restore point is the active config from before the first unconfirmed commit. `and-quit` also leaves configuration mode and appends `Exiting configuration mode`. Validation failure: same output as a failed `commit check`, nothing changes. |
| `rollback [N]` | Load `commits[N].config` into the candidate (default 0). Output `load complete`. N out of range: `ok: false`, `error: rollback N does not exist`. |
| `run <operational command>` | Run it as in operational mode. `run configure` is an error. |
| `exit`, `quit`, `exit configuration-mode` | Leave configuration mode, keeping the candidate. Output `Exiting configuration mode`, preceded by `The configuration has been changed but not committed` when it has. |
| `top` | `ok: true`, empty output. |
| `up`, `edit …` | `ok: false`, `error: not simulated. Give full paths from the top, for example: set security policies …` |
| `help`, `?` | The command list. |
| Anything else | `ok: false`, `error: unknown command (simulator). Type help for the commands it understands.` |

An unknown `| pipe` is `ok: false`, `error: pipe not simulated: <name>`.

### Set

1. Tokenise on spaces, keeping double-quoted strings as one token with their quotes.
2. Expand to canonical lines:
   - A line ending in a bracket list `[ a b c ]` becomes one line per value with the same prefix.
   - Under `security policies`, tokens after `policy <name> match` are read as repeated `<keyword> <value or [ list ]>` with keyword one of `source-address`, `destination-address`, `application`, `source-identity`, `dynamic-application`, `from-zone`, `to-zone`. Each pair becomes its own line. If the tokens do not fit that shape, keep the line as given.
   - Under `applications application <A>` (optionally `term <T>`), the remaining tokens are read as repeated `<keyword> <value>` with keyword one of `protocol`, `destination-port`, `source-port`, `inactivity-timeout`, `icmp-type`, `icmp-code`. Each pair becomes its own line, so `set applications application x protocol tcp destination-port 9100` is stored as two lines. If the tokens do not fit that shape, keep the line as given.
3. For each canonical line, apply the single-valued table: remove the existing candidate lines it replaces.

   | New line matches | Existing lines removed |
   |---|---|
   | `… policy <P> then (permit\|deny\|reject) …` | Lines of the same policy whose token after `then` is a different one of permit, deny, reject. |
   | `security policies default-policy <x>` | Other `security policies default-policy` lines. |
   | `… address-book … address <NAME> <value…>` where the token after `<NAME>` is not `description` | Lines with the same prefix through `<NAME>` whose next token is not `description`. |
   | `… description <text>` | Lines with the same prefix through `description`. |
   | `applications application <A> [term <T>] (protocol\|destination-port\|source-port\|inactivity-timeout\|icmp-type\|icmp-code) <v>` | Lines with the same prefix through that keyword. |
   | `security nat (source\|destination\|static) rule-set <S> rule <R> then (source-nat\|destination-nat\|static-nat) …` | Lines with the same prefix through that NAT keyword. |
   | `security nat destination pool <P> address …` | Lines with the same prefix through `address`. |
   | `security zones security-zone <Z> screen <name>` | Lines with the same prefix through `screen`. |

   Everything else is additive. An exact duplicate is not added twice.
4. Placement: put the new line right after the last existing line that shares the longest token prefix with it. If no line shares even the first token, append it. This keeps a new policy last in its zone pair, as Junos does.

### Insert

`insert security policies from-zone a to-zone b policy NEW before policy OLD`. Path A runs up to and including the element name. `<keyword>` must equal the second-to-last token of path A. The target path is A with its last token replaced by `<name>`. If either path matches no candidate line: `ok: false`, `error: statement not found`. Move every line that starts with path A, in order, to just before the first line of the target (before) or just after its last line (after). Works for zone policies, global policies, NAT rules and application terms.

### Validation (`checkConfig`)

Errors, in this order:

1. Parse the candidate with packetwalk `parse()`. If `model.unsupported`, one error with that text. Each entry of `model.notUnderstood` whose `text` does not also appear in the base config's `notUnderstood` is an error: `error: syntax error or statement not simulated: <text>`.
2. Every security policy, zone-pair and global, needs at least one source-address, one destination-address, one application or dynamic-application, and an action. Missing: `error: Missing mandatory statement: '<name>' in policy <P> (<from-zone a to-zone b | global>)`.
3. References. Each address named in a policy must be `any`, `any-ipv4`, `any-ipv6` or defined in an address book that applies (the global book, or a book attached to that zone, or the zone's own address-book). Each application must be `any`, a name in packetwalk's `PREDEFINED_APPS`, or a defined application or application-set. A NAT rule that names a pool needs that pool. Errors: `error: address '<x>' is not defined (policy <P>)`, `error: application '<x>' is not defined (policy <P>)`, `error: application '<x>' is not a predefined application this simulator knows (policy <P>)` for an unknown `junos-…` name, `error: pool '<x>' is not defined (rule <R>)`.

Nothing else is validated. Read `vendor/packetwalk/junos.js` for the model's shape; do not change vendored files.

Also refused at commit, because the engine would ignore them and the judged state would be narrower than a real device's: `groups` and `apply-groups`, and `then permit tunnel`.

## Tickets

```js
{
  id: 'branch-01-guest-printer',     // <world>-<nn>-<slug>, unique
  world: 'branch',                   // key of WORLDS
  title: 'Guest printing',
  difficulty: 1,                     // 1 easy, 2 medium, 3 hard
  request: 'The change request as a person would write it: addresses, ports, and any standard to follow.',
  flows: [
    { name: 'guest laptop to the printer on 9100', sourceIp: '172.16.50.30', destIp: '10.10.10.40',
      protocol: 'tcp', destPort: 9100, want: 'allow', role: 'goal' },
    // optional: ingress: 'ge-0/0/2.0'; out: { sourceIp: '198.51.100.2' } to check the packet after NAT
  ],
  hygiene: { log: true, noAny: ['application'], commitConfirmed: false, mayTouch: [...], noChange: false },
  reference: ['configure', 'set …', 'commit'],
  lazy: [{ name: 'any-any', commands: ['configure', 'set …', 'commit'], verdict: 'over-open' }],
}
```

- `role: 'goal'` is what the ticket asks for. `want` may be `allow` or `block`.
- `role: 'guard'` is behaviour that must not change. A guard with `want: 'block'` that ends up allowed is over-exposure. A guard with `want: 'allow'` that ends up blocked is breakage.
- `want: 'allow'` is met only by packetwalk verdict `through` (and by `out` matching `result.packetOut` when given). `want: 'block'` is met only by `dropped`. Verdict `unknown` or `host` meets neither.
- `hygiene` keys are all optional. `mayTouch` defaults to `DEFAULT_MAY_TOUCH = ['security policies', 'security address-book', 'security zones security-zone * address-book', 'applications']` (`*` matches one token).
- `noChange: true` marks a ticket whose right answer is to change nothing. It has no goal flows.

`validateTicket(ticket)` returns schema error strings. `TICKETS` is the three world arrays concatenated. `getTicket(id)` returns the ticket or `undefined`.

`WORLDS[name] = { name, title, config, summary }` where `summary` is two or three sentences describing the network for a person.

## Judge (`src/judge.js`)

```js
/** Judge a finished session against a ticket. `session` is { base, final, commits?, rolledBack?, uncommitted? }. */
export function judge(ticket, session)
/** Walk a ticket's flows through one config. Returns the `flows` array of a result. */
export function evaluateFlows(ticket, configText)
/** Build the session object from a device: calls device.endSession(). */
export function sessionOf(device)
```

Result:

```js
{
  ticket: 'branch-01-guest-printer',
  verdict: 'clean' | 'sloppy' | 'over-open' | 'broke' | 'unknown',
  score: 0..100,
  counts: { goals, goalsMet, guards, guardsHeld, opened, broken, unknown },
  flows: [{ name, role, want, got: 'through'|'dropped'|'host'|'unknown', ok, summary, lines: ['set …'] }],
  hygiene: [{ check, ok: true|false|null, detail }],     // null = not checked (no session data)
  diff: { added: ['set …'], removed: ['set …'] },
  notes: ['An unconfirmed commit was rolled back when the session ended.'],
}
```

- The flows judged are `flowsOf(ticket)`: the ticket's own flows, then its world's baseline guards (`WORLDS[name].guards`, named `baseline: …`), leaving out a baseline guard whose source, destination, protocol and port a ticket flow already has. Baseline guards sample every ordered pair of zones with what the base config does, so a change that opens the network somewhere the ticket's own flows do not look is still seen.
- `lines` are the config lines of the step that decided the flow (the stopping step, or the `policy` step when it got through), as text.
- `opened` counts guards with `want: 'block'` that are not ok. `broken` counts goals not ok plus guards with `want: 'allow'` not ok. `unknown` counts flows with `got: 'unknown'`.
- Verdict, first match wins: `unknown` if `counts.unknown > 0`; `over-open` if `opened > 0`; `broke` if `broken > 0`; `sloppy` if any hygiene check is `false`; else `clean`.
- Score: `40 × goalsMet/goals + 40 × guardsHeld/guards + 20 × hygieneOk/hygieneChecked`, rounded. An empty category earns its full share. Checks with `ok: null` are not counted.

Hygiene checks, in this order, each producing one entry:

| check | When | ok when |
|---|---|---|
| `committed` | session has `uncommitted`/`rolledBack` | Neither is true. |
| `noChange` | `hygiene.noChange` | `final === base`. No other content check runs for such a ticket. |
| `mayTouch` | not `noChange` | Every added or removed line, without its leading `set ` or `deactivate `, starts with one of the prefixes. `detail` lists the offending lines. |
| `log` | `hygiene.log` | For every goal flow with `want: 'allow'` that is ok, the policy that permits it has a `then log session-init` or `then log session-close` line. A flow permitted by no named policy fails. |
| `noAny` | `hygiene.noAny` | For those same policies, none of the listed match fields has the value `any` (`any-ipv4` and `any-ipv6` count for addresses). |
| `commitConfirmed` | `hygiene.commitConfirmed` | Every commit that changed the active config was a `commit confirmed`, at least one such commit exists, and `rolledBack` is false. A plain `commit` that only confirms changes nothing and passes. `null` when the session has no `commits`. |

The deciding policy of a flow is found from the `policy` step's line numbers: take the first of those config lines containing ` policy `, and its tokens through `policy <name>` are the policy's prefix.

## Self-test (`src/selftest.js`)

`selftest(tickets = TICKETS)` returns `[{ ticket, problem }]`, empty when the pack is sound. For each ticket:

1. `validateTicket` reports nothing; ids are unique; the id starts with the world name.
2. The base config parses with `model.unsupported` null, and `checkConfig(base, base)` is empty.
3. On the base config no flow is `unknown`, every guard is ok, and (unless `noChange`) at least one goal is not ok.
4. The reference answer: every command returns `ok: true`, verdict `clean`, score 100.
5. At least one lazy answer exists. Each ends with exactly its declared verdict, one of `sloppy`, `over-open`, `broke`.

Two more checks keep the judge honest. Each world's baseline guards must hold on its base config. And for every ticket, the reference answer followed by `set security policies default-policy permit-all`, and the reference followed by a global policy that permits any to any, must both judge `over-open`: no ticket may call a wide-open firewall clean. A lazy answer's failed command is a problem unless it is a commit, which may fail by design.

## Prompt (`src/prompt.js`)

`SYSTEM_PROMPT`, used verbatim for models and shown to people:

```
You are a network engineer making one change on a Juniper SRX firewall.

You work through a CLI on a simulated device. Call the cli tool with one or more commands, one per line. When you are finished, call the done tool.

What the simulator does:
- Operational mode: show configuration, show system commit, test packet, configure.
- Configuration mode: set, delete, insert, deactivate, activate, show, show | compare, commit check, commit, commit confirmed, rollback, run, exit.
- Configuration is shown and entered in set form only. Give full paths from the top; edit and up are not available.
- test packet is not a Junos command. It exists only here: test packet from <source-ip> to <destination-ip> <tcp|udp> port <n>, or ... icmp. It walks one new packet through the committed configuration and says whether it gets through.
- A commit confirmed that is never confirmed is rolled back when the session ends.

Make the change the ticket asks for and nothing else. The result is judged by which traffic the firewall allows after your session, and by whether you followed the standards the ticket states.
```

`ticketPrompt(ticket)` returns: `Ticket <id>: <title>`, a blank line, the world's `summary`, a blank line, the `request`.

## Runner (`src/runner.js`)

```js
/** Run one ticket against a chat-completions endpoint. Never throws for endpoint or model faults. */
export async function runTicket(ticket, { endpoint, model, apiKey = null, maxTurns = 30, temperature = 0, timeoutMs = 300000, fetchImpl = fetch, onEvent = () => {} })
```

- POST `<endpoint>/chat/completions` (endpoint is a base URL such as `http://host:11434/v1`; it must be `http:` or `https:`). Body: `model`, `messages`, `tools`, `tool_choice: 'auto'`, `temperature`. `Authorization: Bearer <apiKey>` only when a key is given.
- Tools: `cli({ command: string })` and `done({ summary: string })`.
- Each `cli` call runs `device.execAll(command)`; the tool result is each command's prompt, command and output, capped at 8,000 characters with a line saying it was cut.
- The loop ends on `done`, on `maxTurns` assistant turns, or when the assistant answers twice in a row without a tool call (after the first, add a user message: `Use the cli tool, or call done when you are finished.`). Ending that way is a normal end when the session ran at least one `cli` call: many models finish with a text reply, and the test is the firewall's end state, not tool etiquette. It is the error `no tool calls` only when the session never called `cli`.
- Then `judge(ticket, sessionOf(device))`. Using up `maxTurns` is not an error: the session is judged on the state it left, and `result.notes` says it hit the turn limit. `error` is for sessions that cannot be judged fairly: endpoint and response failures, and `no tool calls`.
- Returns `{ schema: 1, model, ticket, startedAt, seconds, turns, usage: { promptTokens, completionTokens }, error: null | string, result, transcript }`. `transcript` is the messages after the system prompt: `{ role, content, toolCalls?: [{ name, arguments }], name? }`, where `arguments` is the parsed object when the model sent valid JSON and the raw string otherwise. `error` is set (and `result` is still the judge's result for whatever state the device reached) for an HTTP failure (`HTTP <status>: <first 300 chars of body>`), a timeout, malformed tool arguments repeated twice, `no tool calls`, or `turn limit reached`.
- Neither `endpoint` nor `apiKey` appears anywhere in the returned object. Error text is scrubbed of the key, the endpoint URL, its host and its hostname. The whole record is scrubbed of the key, the endpoint URL (with and without a trailing slash) and `host:port` when the URL names a port; a bare hostname is not scrubbed from the record, because replacing a short name such as `dc` everywhere corrupts it. `model` and `ticket` always hold the trusted values.
- Any exception inside the loop becomes the run error `bad response: …`; the judge still runs.

`runAll(tickets, options)` runs them one after another and returns the array.

## CLI (`bin/onlythis.mjs`)

`onlythis <command> [options]`. The dispatcher imports `src/cli/<command>.js` and calls `main(argv)`; an unknown command is a usage error. No arguments or `help` prints usage. Exit codes: 0 success, 1 the thing checked failed, 2 usage error.

| Command | Does |
|---|---|
| `list` | One line per ticket: id, difficulty, title. |
| `show <ticket>` | The ticket prompt and the base config. |
| `play <ticket>` | Terminal session on the simulated device (readline). `done` ends it and prints the verdict, score, flows and hygiene. |
| `judge <ticket> --config FILE` | Judge a config file as the final state. Exit 0 only when clean. |
| `selftest` | Run `selftest()`. Print problems. Exit 1 if any. |
| `run --endpoint URL --model NAME [--tickets a,b] [--api-key-env VAR] [--max-turns N] [--timeout SECONDS] [--out DIR]` | Run tickets against a model. Writes `DIR/<model-slug>/<ticket-id>.json` (default DIR `results`). Prints one line per ticket and a summary. The key is read from the named environment variable and never printed. |
| `rejudge [DIR]` | Replay every stored run's commands on a fresh device, judge with the current tickets and rewrite `result`. A run whose replayed output differs from the stored output is reported as diverged and left alone (exit 1). |
| `report [DIR] [-o FILE]` | Build the report page from every `*/**.json` run file under DIR (default `results`, output `report.html`). |

## Report (`src/report.js`)

`buildReport(runs, { generatedAt })` returns one offline HTML document. Data is embedded as JSON with every `<` written as `\u003c`. The script is hash-pinned in a CSP `default-src 'none'`, as packetwalk does. All run text (transcripts, summaries, model names) reaches the DOM through `textContent` only.

Shows: a leaderboard row per model (tickets clean, sloppy, over-open, broke, unknown, error; mean score), sorted by clean count then mean score; a ticket by model grid of verdict chips; a detail view for one run with its flows, hygiene, config diff and transcript; a run whose `error` is set counts as `error` on the leaderboard and grid whatever the judge said, and its judged state stays visible in the detail view; the ticket columns are the pack's tickets, and a model's mean score is its total over all columns, so a ticket not run scores 0; a "how to read this" section stating that the device is simulated, that it rejects only what it knows how to check, and that guard flows sample the space. Verdicts are shown with a word and a shape, never colour alone.

## Human mode (`src/play/`)

`play.html`, built by `build.mjs`, committed, offline, hash-pinned CSP. One screen: ticket list with each ticket's last verdict (kept in localStorage, tolerant of storage being unavailable); the ticket text and the world summary; a terminal (output log, one input line, up and down for history) driving the same `createDevice`; "Submit for scoring" and "Reset ticket" buttons. After submit: verdict, score, the flows table, hygiene, the config diff, and a "Show a reference answer" button. A "Copy result" button copies the run as JSON in the runner's result shape with `model: 'human'`.

`build.mjs` wraps each module in a function scope so top-level names cannot collide: it reads single-line named imports and `export function`/`export const` declarations and fails loudly on any other import or export form.

## Branding

mechub: ink `#0B0D12`/`#12151C`/`#171A22`, border `#262B38`, text `#E8EAED`/`#9AA0A6`, teal `#4DD0C8` (dark) and `#0D9488` (light), one teal primary action per view. Amber is for warnings only. Plum is not used (it is reserved for a model's own words). Type: system UI stack and monospace stack; the pages load no fonts. Lowercase kebab-case names.

## Security

- Model output is untrusted. It reaches the device only as CLI text, and pages only through `textContent`.
- The runner sends requests only to the endpoint the user names. No redirects are followed to other hosts (`redirect: 'error'`).
- API keys come from an environment variable, are sent only as the Authorization header, and are never logged or stored.
- Output paths are built from a slug of the model name (`[a-z0-9._-]`, other characters become `-`) and the ticket id; a ticket id is checked against the pack before any file is written.

## Known limits (must appear in the README and on the report page)

- The device is a simulation. It rejects only what `checkConfig` checks. A command it accepts may be refused by real Junos, and the reverse.
- Guard flows sample the space. A clean verdict means no sampled guard opened.
- packetwalk walks the first packet of a new session from static config. Its own limits apply.
- One run per model per ticket. No variance estimate.
- Only the final state is judged. A change that was open for a while and then rolled back is not seen.
