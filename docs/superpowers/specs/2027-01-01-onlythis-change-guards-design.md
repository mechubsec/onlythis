# onlythis: guard flows picked from the change

Date: 2027-01-01. Status: **proposed**. Nothing here is built; the owner approves it first.

## Problem

Guards are the ticket's own flows plus one TCP port, one UDP port and ping between every pair of zones. A change that opens any other port is not seen. Measured on v0.1.0: the `branch-01-guest-printer` reference answer followed by a global any-to-any permit on tcp/31337 judges **clean, 100**.

## What "from the change" can and cannot mean

A comparison of the base and final configs can find every packet that is newly allowed. It cannot know which of those the ticket wanted: the goal flow names one host, while the request may grant a subnet. So any approach that closes the gap needs each ticket to say what may open.

```js
// What the request grants, at most, as the sender addresses it (before NAT).
opens: [{ source: '172.16.50.0/24', dest: '10.10.10.40/32', protocol: 'tcp', ports: [9100, 9100] }]
```

A ticket that only closes or changes nothing has `opens: []`.

## Approaches

**A. Probes from the changed lines.** Take the addresses and ports named in added or removed lines, and walk them between every pair of zones on both configs. Cheapest. It is a heuristic: deleting or reordering a deny, or `application any`, exposes traffic that no changed line names, so probe ports have to be guessed again.

**B. Exact comparison of the two configs (recommended).** The engine decides a first packet by testing addresses and ports against a finite set of boundaries. Cut the address and port space at every boundary in the base config, the final config and the ticket's `opens`. Every packet in one cell gets the same answer, so walking one packet per cell compares the whole modelled space.

**C. Random packets.** Simple, but one port among 65,535 is almost never drawn. A fixed seed makes it repeatable, not complete. Rejected.

A symbolic analyser would also be exact, but it is a second engine that has to agree with the first. Not considered further.

## Design (B)

New module `src/exposure.js`, browser-safe. `exposed(ticket, baseText, finalText)` returns the cells that are newly open and outside `ticket.opens`.

Boundaries come from:

- every address prefix and range in either parsed config (interfaces, routes, address books, NAT rules and pools), and in `opens`;
- every source and destination port range in either config, including those of the **predefined applications and system services the configs name**. These live in `vendor/packetwalk/apps.js`, not in the config; a first prototype left them out and missed tcp/445;
- destination and static NAT: policy and route boundaries on the translated address or port are mapped back to what the sender addresses.

Each cell is walked for tcp, udp and ping, IPv4 and IPv6, on the final config, and on the base config only if the final one does not drop it.

| Base | Final | Outside `opens` means |
|---|---|---|
| dropped | through or host | `over-open` |
| dropped, through or host | unknown | `unknown` |
| through or host | through or host | nothing |
| unknown | anything | nothing (a base config with unknown flows already fails `selftest`) |

**Reporting.** Each exposure becomes a guard row, `newly open: 10.10.60.0 → 10.10.10.30 tcp/31337`, merged by destination, protocol and port and capped at 5. The judge's verdict order and score formula do not change. With no exposure, no rows are added. The existing ticket and baseline guards stay: they also catch breakage.

**Cost, measured with a throwaway prototype.** 11,000 to 32,000 cells and 0.2 to 0.4 s per ticket's reference answer, 6 s for all 20. The prototype had no source-port dimension and no NAT mapping-back, so the built version will be somewhat slower. `selftest` judges each ticket several times and should stay inside the 5 minute CI limit; that has to be checked. The play page runs it once per submit.

**Tests.** An unsampled-port canary in `selftest`, beside the four wide-open ones. A test that throws seeded random packets at every canary and lazy answer: any newly open one must fall in a reported cell. It is the check that no boundary was missed.

## What "exact" does not cover

- Only what the walker models: the first packet of tcp, udp and ping. A permit for another IP protocol (ESP, GRE) or ICMP type is not probed.
- The ingress interface is inferred from the source address. Spoofed sources on another interface are not probed.
- Only the final state is judged, as before.
- A NAT or routing form the mapping-back does not handle could hide a boundary. The random-packet test reduces this risk; it does not remove it.

## Existing results and v0.1.0

- A verdict can only get worse: to `over-open`, or to `unknown`. A run with no exposure keeps its v0.1.0 verdict and score exactly. A run with exposure loses a little score and any better verdict.
- `rejudge` replays stored commands, so no model has to run again.
- Estimate for the 60 local first-result runs: **none changes**. Each was compared with what its ticket's reference answer opens, standing in for `opens`, which does not exist yet. The prototype did not check replayed output as `rejudge` does.
- Scores from v0.1.0 and from this judge are not the same measure. Ship it as 0.2.0, put `judge: 2` in each result (absent means 1), and have `report` stop on mixed values and say to run `rejudge`.

## Questions for the owner

| # | Question | Recommended answer |
|---|---|---|
| 1 | Build B, the exact comparison? | Yes. |
| 2 | Add `opens` to all 20 tickets, written as the most the request grants? Deriving it from the reference answer would fail other correct answers. | Yes, and review those 20 entries by hand: they are now part of the answer key. |
| 3 | If a request names one host or one port, is anything wider `over-open`, even the rest of the subnet? | Yes. A subnet is allowed only where the request names the subnet. |
| 4 | When the engine cannot tell whether something newly opened, is the run `unknown`? | Yes. Never call it clean. |
| 5 | Also report traffic newly **blocked** outside what the ticket asks? | Not now. It needs a second list per ticket; goals and guards sample breakage today. |
| 6 | Keep the score formula, with exposures as failed guard rows? | Yes. The verdict carries the ranking. |
| 7 | Release as 0.2.0 and refuse to mix judge versions on one report? | Yes. |

## Delivery, once approved

Small PRs in this order: `exposure.js` with its tests, unused by the judge; `opens` on the tickets; the judge, `selftest`, `rejudge`, report, `play.html` and docs switched over together, as 0.2.0.
