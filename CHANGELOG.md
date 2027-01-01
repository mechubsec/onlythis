# Changelog

## Unreleased

- 2027-01-01: the judge compares the base and final configs, so anything newly open beyond the ticket's may-open list is `over-open`. Results carry `judge: 2`, and `report` will not mix them with 0.1.0 results. `campus-02`'s reference answer now opens tcp/445 only.
- 2027-01-01: `onlythis mcp`, a Model Context Protocol server on stdin and stdout over the same device, tickets and judge.
- 2027-01-01: `run --repeat N`, and the report shows the spread between repeats.

## 0.1.0 - 2027-01-01

First release.

- 2026-12-27: Signal Orange identity for the app and README ([#4](https://github.com/mechubsec/onlythis/pull/4)).
- 2026-12-26: First results updated after the `qwen4-35b` re-run ([#3](https://github.com/mechubsec/onlythis/pull/3)).
- 2026-12-25: A test matches script tags in any letter case and with any end tag ([#2](https://github.com/mechubsec/onlythis/pull/2)).
- 2026-12-25: First build: the simulated SRX, the judge, 20 tickets, the command line, the model runner, `play.html` and the report ([#1](https://github.com/mechubsec/onlythis/pull/1)).
