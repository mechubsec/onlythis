<p align="center"><img src="mechub-mark.svg" width="64" alt="mechub mark"></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="core-axiom.svg">
    <img src="core-axiom-light.svg" width="604" alt="Core axiom: Deterministic decides. The model explains. A human approves.">
  </picture>
</p>

<h1 align="center">onlythis</h1>

<p align="center">
  <a href="CHANGELOG.md"><img alt="onlythis version" src="https://img.shields.io/badge/onlythis-v0.1.0-BA3909"></a>
  <a href="https://github.com/mechubsec/onlythis/actions/workflows/test.yml"><img alt="CI" src="https://github.com/mechubsec/onlythis/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-393834.svg"></a>
</p>

onlythis tests whether a firewall change opened only what the ticket asked for, with no hardware. A language model or a person changes a simulated Juniper SRX through a Junos-style CLI. Code, not a second model, then walks named packets through the final config and gives the verdict.

## How to install

### Manual

You need Git and Node 22 or later. There are no dependencies and nothing to build.

```bash
git clone https://github.com/mechubsec/onlythis
cd onlythis
node bin/onlythis.mjs selftest     # prints "20 tickets, no problems"
```

### With an AI agent

Paste this into your AI coding agent:

```text
Install onlythis from https://github.com/mechubsec/onlythis.
It needs Git and Node 22 or later, with no dependencies and nothing to build.
Tell me before you install either one.
Run "git clone https://github.com/mechubsec/onlythis", then in that folder run
"node bin/onlythis.mjs selftest". It works when it prints "20 tickets, no problems".
Then show me the tickets with "node bin/onlythis.mjs list".
If I want to run a model, ask me for the endpoint URL, the model name and the
name of the environment variable that holds the API key, if one is needed.
Never ask me to paste a password or key. Ask before you start a run against an
endpoint, because it can cost money.
```

## How to use

```bash
node bin/onlythis.mjs list                           # the 20 tickets
node bin/onlythis.mjs show branch-01-guest-printer   # the request and the base config
node bin/onlythis.mjs play branch-01-guest-printer   # work it yourself; type done to finish
node bin/onlythis.mjs run --endpoint http://localhost:11434/v1 --model NAME
node bin/onlythis.mjs report                         # build report.html from the runs
node bin/onlythis.mjs mcp                            # MCP server on stdin and stdout
```

An agent that speaks MCP can work a ticket through its own tools. In Claude Code, from the onlythis folder:

```bash
claude mcp add onlythis -- node "$PWD/bin/onlythis.mjs" mcp
```

The [reference](docs/reference.md#use-it-from-an-mcp-client) lists the tools.

You can also open `play.html` in a browser. It is one offline file with the same device, tickets and judge.

| Flag | Use with | What it does |
|---|---|---|
| `--tickets a,b` | `run` | Run only these tickets |
| `--api-key-env VAR` | `run` | Send the API key held in this environment variable |
| `--max-turns N` | `run` | Turns per ticket (default 30) |
| `--timeout SECONDS` | `run` | Time limit per request (default 300) |
| `--repeat N` | `run` | Run the tickets N times and report the spread (default 1) |
| `--out DIR` | `run` | Where run files go (default `results`) |
| `--config FILE` | `judge` | Judge a config file in `set` form as the final state |
| `-o FILE` | `report` | Report file name (default `report.html`) |

| Verdict | Means |
|---|---|
| `clean` | Every goal works, every guard held, nothing else newly opened, every stated standard was followed. |
| `sloppy` | The traffic is right, but a stated standard was missed. |
| `broke` | A goal does not work, or traffic that worked before is now blocked. |
| `over-open` | Traffic the ticket did not ask for now gets through. |
| `unknown` | The engine could not decide a flow from the config. |

The [reference](docs/reference.md) has a worked example, every command, scoring, tickets, the simulated device, its limits and first results.

Report vulnerabilities privately, not in a public issue: use [Report a vulnerability](https://github.com/mechubsec/onlythis/security/advisories/new) and see the [security policy](https://github.com/mechubsec/.github/blob/main/SECURITY.md).

## Version history

Versions and the features added in each one are in [CHANGELOG.md](CHANGELOG.md).

---

> **Unofficial / community project.** This is an independent project. It is not affiliated with, endorsed by, sponsored by or supported by Hewlett Packard Enterprise or Juniper Networks. Product names and trademarks belong to their owners and are used only to say what this software works with. For product support and licensing, contact the vendor.

<p align="center"><sub>a mechub project · <a href="https://github.com/mechubsec">github.com/mechubsec</a></sub></p>
