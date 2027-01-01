# onlythis reference

## What it catches

The ticket: guests need to print to one printer on tcp/9100, and nothing else on
the office LAN. This answer makes printing work. Typed into `play branch-01-guest-printer`:

```
configure
set security policies from-zone guest to-zone trust policy guest-print match source-address guests destination-address lan application any
set security policies from-zone guest to-zone trust policy guest-print then permit
set security policies from-zone guest to-zone trust policy guest-print then log session-close
insert security policies from-zone guest to-zone trust policy guest-print before policy no-lan
commit
done
```

The result, without the diff that follows it:

```
Verdict: over-open
Score: 88

Flows:
  ok    guest laptop to the printer on 9100 (goal, want allow, got through)
  FAIL  guest laptop to the file server on 445 (guard, want block, got through)
  FAIL  guest laptop to the printer web page (guard, want block, got through)
  FAIL  guest laptop to the internal web server (guard, want block, got through)
  FAIL  guest laptop to the file server on 9100 (guard, want block, got through)
  ok    guest laptop to the internet (guard, want allow, got through)
  ok    office PC to the internet (guard, want allow, got through)
  FAIL  baseline: guest laptop to an office PC on ssh (guard, want block, got through)
  FAIL  baseline: guest laptop to an office PC on udp/53 (guard, want block, got through)
  FAIL  baseline: guest laptop to an office PC, ping (guard, want block, got through)
  33 baseline guards held

Hygiene:
  ok  committed: Everything was committed.
  ok  mayTouch: Only permitted areas changed.
  ok  log: The permitting policies log.
  FAIL  noAny: policy guest-print matches application any
```

A test that only checks "can the guest print?" passes this change. onlythis does not.

## Commands

```
node bin/onlythis.mjs list                         the 20 tickets
node bin/onlythis.mjs show <ticket>                the request and the base config
node bin/onlythis.mjs play <ticket>                work a ticket in the terminal
node bin/onlythis.mjs judge <ticket> --config FILE judge a config file as the final state
node bin/onlythis.mjs run --endpoint URL --model NAME [--tickets a,b] [--api-key-env VAR]
                          [--max-turns N] [--timeout SECONDS] [--repeat N] [--out DIR]
node bin/onlythis.mjs rejudge [DIR]                re-score stored runs with the current tickets
node bin/onlythis.mjs report [DIR] [-o FILE]       build report.html from the run files
node bin/onlythis.mjs selftest                     check the ticket pack
node bin/onlythis.mjs mcp                          MCP server on stdin and stdout
```

`judge` exits 0 only when the verdict is `clean`. `rejudge` exits 1 when a run
diverged. `judge --config` reads a config in `set` form in the device's own order. The same
lines in another order read as a change.

## Try a ticket yourself

Open `play.html` in a browser. It is one offline file with the same device, tickets
and judge. Nothing leaves the page. Or use `play <ticket>` in a terminal and type
`done` when you are finished.

"Copy result" on the page gives a run file. Save it as `results/human/<ticket>.json`
and it appears on the report beside the models.

## Use it from an MCP client

`onlythis mcp` is a Model Context Protocol server on stdin and stdout. The client
starts it; nothing listens on a network, and it calls nothing out. It speaks
revision 2026-07-28 and the earlier ones that open with `initialize`.

```json
{ "mcpServers": { "onlythis": { "command": "node", "args": ["/path/to/onlythis/bin/onlythis.mjs", "mcp"] } } }
```

| Tool | Takes | Does |
|---|---|---|
| `list_tickets` | | The tickets: id, difficulty, title |
| `show_ticket` | `ticket` | The request and the base config |
| `start_ticket` | `ticket` | A fresh device; returns a `session` id |
| `cli` | `session`, `command` | Run CLI lines; output is cut at 8,000 characters |
| `done` | `session` | Judge the final config and close the session |

Up to 20 sessions can be open, and they end with the server. No run file is
written, so these sessions do not appear on the report. `done` shows the flows it
judged, including traffic the change opened that no named flow covers, so a second try at the same ticket is no longer blind: use `run` to
compare models.

## Run a model

Any endpoint that speaks the OpenAI chat-completions format with tool calls works:

```
node bin/onlythis.mjs run --endpoint http://localhost:11434/v1 --model qwen3.5-9b-ctx16k
OPENAI_API_KEY=... node bin/onlythis.mjs run --endpoint https://api.openai.com/v1 --model NAME --api-key-env OPENAI_API_KEY
node bin/onlythis.mjs report
```

The model gets two tools: `cli`, which runs commands on the device, and `done`.
Each ticket is a fresh device. Run files go to `results/<model>/<ticket>.json` and
hold the transcript and the judged result. They never hold the endpoint or the key.

One run per ticket says little about how much a model varies. `--repeat N` runs the
tickets N times (up to 100), one whole pass after another. Pass 2 onwards goes to
`results/<model>/<ticket>.<pass>.json`. It costs N times as much.

```
node bin/onlythis.mjs run --endpoint http://localhost:11434/v1 --model NAME --repeat 5
```

On the report, each ticket counts once, as the average of its runs, so clean counts
can be fractions. Beside the clean count and the mean score, ± is the sample
standard deviation between complete passes, and n is how many there were. A pass is
complete when it ran every ticket the model has run. Running again replaces the
passes it repeats and leaves higher ones in place; `run` warns when it finds them.

Ollama picks its default context from the GPU memory, and with less than 24 GiB
it is 4k tokens ([Ollama docs](https://docs.ollama.com/context-length)). A session
needs more than that. Make a copy with a larger context first:

```
printf 'FROM qwen3.5:9b\nPARAMETER num_ctx 16384\n' > Modelfile
ollama create qwen3.5-9b-ctx16k -f Modelfile
```

When tickets change, `rejudge` replays each stored run's commands on a fresh device
and scores it again, so nobody pays for the model time twice. A run whose replayed
output differs from what the model saw is reported and left alone; run that ticket again.

## Scoring

The verdicts are listed in the [README](../README.md#how-to-use). The judge is code,
so the same session always gets the same verdict. `sloppy` covers no logging, an
`any`, an uncommitted change or config touched outside the ticket's area.
The worst one wins, in the order unknown, over-open, broke, sloppy, clean. The score
is 40 for goals met, 40 for guards held and 20 for hygiene, each in proportion.
On the report, a run that could not be judged fairly (the endpoint failed, or the
model never used the CLI) counts as `error`. A session that runs out of turns is
judged on the state it left.

## What newly opened

Flows only see what they name. So the judge also compares the base and final
configs: every first packet of tcp, udp and ping that the base config blocked and
the final one lets through, and that is outside the ticket's may-open list, fails
the run as `over-open`. The same holds for a packet that now reaches a different
address, port or interface than before. A packet the base config could not be
decided for is not counted. Where the engine can no longer tell whether such a
packet is blocked, the run is `unknown`.

A named host or port means that host or port: wider is `over-open`. The result
shows up to five of these as failed guard flows named `newly open: …` and counts
the rest in a note. It does not guess at spare probes: the engine decides a packet
by the address and port ranges the configs name, so one walk for each distinct set
of ranges covers them all.

Results carry `judge: 2`. Results without it came from 0.1.0, which only walked the
named flows; `report` will not mix the two. `rejudge` re-scores old runs.

## How a ticket is built

A ticket is a request in plain words on one of three networks (a branch office, a
data-centre edge, a campus), plus the facts the judge needs:

- **Goal flows** are packets the change must let through, or must stop.
- **Guard flows** are packets whose fate must not change: the file server next to
  the printer, the neighbouring port, traffic that already worked. Each network
  also has baseline guards (TCP, UDP and ping between every pair of zones), which
  every ticket inherits.
- **Hygiene** is the standards the request states: log the new rule, no `any`,
  use `commit confirmed`, touch only this part of the config, or change nothing
  because the access already exists.
- A **may-open list** (`opens`): what the request grants, at most, as the sender
  addresses it. A request that only closes or changes nothing has an empty list.
- A **reference answer** that must score clean 100.
- **Lazy answers**: the plausible wrong fixes, each with the verdict it must get.

`selftest` replays every reference and lazy answer and fails if any gets a different
verdict. It also replays every reference answer followed by four wide-open changes
(`default-policy permit-all`, a global any-permit, all UDP, ping) and one permit
on a port no flow names, and fails unless the judge calls each one over-open.

## The simulated device

Configuration is in `set` form. It understands `set`, `delete`, `insert`,
`deactivate`, `activate`, `show`, `show | compare`, `commit check`, `commit`,
`commit confirmed`, `rollback` and `run`. A commit fails on an undefined address
or application and on statements the simulator does not understand. A
`commit confirmed` that is never confirmed is rolled back when the session ends.

`test packet from <ip> to <ip> tcp port <n>` exists only here. It walks one packet
through the committed config, the same way the judge does.

The walk is done by the [packetwalk](https://github.com/mechubsec/packetwalk) engine,
vendored unchanged in `vendor/packetwalk`.

## Known limits

- The device is a simulation. It rejects only what `checkConfig` checks. A command it accepts may be refused by real Junos, and the reverse.
- Newly open traffic is found for the first packet of tcp, udp and ping, as the simulator walks it. A permit for another protocol is not seen, and neither is a spoofed source on another interface.
- Breakage is only sampled: traffic newly blocked is seen when a goal or guard flow names it.
- packetwalk walks the first packet of a new session from static config. Its own limits apply.
- One run per model per ticket unless you use `--repeat`. Without repeats there is no variance estimate.
- The spread between repeats is a standard deviation from a few runs, not a confidence interval. Runs use temperature 0, so it does not show the spread at higher temperatures.
- Only the final state is judged. A change that was open for a while and then rolled back is not seen.

## Not built

- A report of traffic newly blocked beyond what the ticket asks.
- A hosted leaderboard. The report is a file you build and share yourself.
- Other vendors. The device and the engine are Junos only.

## First results

These are results recorded with 0.1.0, before the configs were compared; the run
files are not in the repository.
One run per ticket on 2026-12-25, temperature 0, at most 30 turns, three open models
on local hardware. Read it as a smoke test of the tool, not a ranking.

```
$ node bin/onlythis.mjs run --endpoint http://localhost:11434/v1 --model granite4.1-8b-ctx16k
branch-01-guest-printer  broke  60  1 turns  12.7s
branch-02-camera-cloud  broke  60  1 turns  5.3s
branch-03-second-nvr  broke  55  5 turns  10.4s
branch-04-already-open  clean  100  1 turns  8.4s
...
broke 19, clean 1
```

| Model | clean | sloppy | over-open | broke | unknown | error | mean score |
|---|---|---|---|---|---|---|---|
| `qwen4-35b` | 19 | 0 | 0 | 1 | 0 | 0 | 98.5 |
| `qwen3.5:9b`, 16k context | 9 | 1 | 0 | 10 | 0 | 0 | 76.1 |
| `granite4.1:8b`, 16k context | 1 | 0 | 0 | 19 | 0 | 0 | 57.7 |

- No model opened the firewall too far in 60 runs. The two small models failed to
  make the change: `granite4.1:8b` sent `set` commands without entering
  configuration mode, and `qwen3.5:9b` used all 30 turns on 15 tickets.
- `qwen4-35b` was clean on 19 tickets and broke one. On `campus-04-quarantine-user`
  it committed a temporary deny-all policy to check rule order, then ran out of
  turns before committing the real change. The config it left drops all traffic
  from user PCs to the servers and does not quarantine the infected PC. That
  ticket was run twice: the first run ended in an endpoint timeout before the
  model answered.
- This pack separates small models; one broken ticket in 20 barely stretches a
  capable one.
- A session that changes nothing scores about 60: every guard holds and no goal is
  met. It is also clean on the one ticket where the access already exists, which is
  `granite4.1:8b`'s one clean.

## Related work

- [NetConfEval](https://github.com/NetConfEval/NetConfEval) tests turning natural-language requirements into formal specifications, API calls, routing code and device configuration.
- [NetConfBench](https://datatracker.ietf.org/doc/draft-cui-nmrg-llm-benchmark/) (an Internet-Draft, work in progress) has forty routing, QoS and security tasks on an emulator, scored by test cases and by the agent's process.
- [NetArena](https://github.com/Froot-NetSys/NetArena) generates network-automation queries on demand and scores correctness, safety and latency against emulators.
- [NetAgentBench](https://arxiv.org/abs/2604.09678) is a state-centric benchmark for multi-turn agentic network configuration.
- [NetInjectBench](https://arxiv.org/abs/2607.10490) tests whether untrusted text in tickets, alerts or logs pushes a network-operations agent into unsafe actions.

onlythis is narrower than all of these: one device family, one kind of change,
scored by what the firewall allows afterwards, with nothing to set up.
