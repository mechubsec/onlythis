# Contributing

The [mechub contribution guide](https://github.com/mechubsec/.github/blob/main/CONTRIBUTING.md) applies.

## Build and test

```bash
node --test
node bin/onlythis.mjs selftest
node build.mjs
```

`src/device.js` is the simulated device, `src/judge.js` the judge, `src/tickets/`
and `src/worlds/` the tickets and their networks, `src/runner.js` the model loop.
`build.mjs` bundles `src/play/` into `play.html`, which is committed. A test fails
if it is stale. The design is in [docs/superpowers/specs](docs/superpowers/specs).

## Add a ticket

Add an object to `src/tickets/<network>.js` (copy a neighbour), then run
`node bin/onlythis.mjs selftest` and `node build.mjs`. A request must state every
standard it is judged on, and must not hint at the trap.

`opens` is part of the answer key: what the request grants at most, as the sender
addresses it. Write it from the request, not from the reference answer.
