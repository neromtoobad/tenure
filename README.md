# Tenure

**Liquidity campaigns on Cardano that pay people for staying.**

[![ci](https://github.com/neromtoobad/tenure/actions/workflows/ci.yml/badge.svg)](https://github.com/neromtoobad/tenure/actions/workflows/ci.yml)

**Live app:** [tenure-ecru.vercel.app](https://tenure-ecru.vercel.app) (preprod) ·
**Spec:** [`spec/tenure.md`](spec/tenure.md) ·
**Preprod addresses and transactions:** [below](#deployed-on-preprod) ·
**Pitch:** [`pitch/pitch.pdf`](pitch/pitch.pdf) ·
**Demo video (2 min):** [youtu.be/uTKDQsOB3c4](https://youtu.be/uTKDQsOB3c4)

[![Watch the 2-minute demo: every join, seat sale and exit in it is a real preprod transaction made through the live app](https://img.youtube.com/vi/uTKDQsOB3c4/maxresdefault.jpg)](https://youtu.be/uTKDQsOB3c4)

The demo above: every join, seat sale and exit in it is a real preprod transaction made through the live app ([listed below](#deployed-on-preprod)).

![Tenure on preprod: the live campaign, its reward pot and the share already reserved for members](docs/screens/earn.png)

### Where to look

| If you want to see | Go to |
|---|---|
| The protocol, invariants and threat model | [`spec/tenure.md`](spec/tenure.md) |
| The validators | [`position.ak`](on-chain/validators/position.ak) (Join mint, Exit spend), [`pot.ak`](on-chain/validators/pot.ak) |
| Every attack and the test that refuses it, and the mutation test | [Security](#security) |
| Property tests over generated inputs | [`properties.test.ak`](on-chain/validators/properties.test.ak) |
| A full campaign on a real devnet | [`contract.integration.test.ts`](off-chain/src/contract.integration.test.ts), run by `just test` and by [CI](.github/workflows/ci.yml) |
| What runs on preprod, and what it costs | [Deployed on preprod](#deployed-on-preprod), [Costs](#costs-measured-on-preprod) |
| How ContractsLibrary is used | [What we use from ContractsLibrary](#what-we-use-from-contractslibrary) |
| Who pays, and how Tenure earns | [`pitch/pitch.pdf`](pitch/pitch.pdf) |

### Try it in five minutes (preprod)

1. Install a CIP-30 wallet (Lace or Eternl), switch it to **preprod**, and get
   test ADA from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
2. Open [tenure-ecru.vercel.app](https://tenure-ecru.vercel.app) and click
   **Connect wallet**.
3. Scroll to **Test tokens** and click **Mint 100M of each LP**: LP_A and LP_B
   are free test tokens under an open policy.
4. In **Pools**, open LP_A, type an amount and click **Join**. Your whole reward
   to the end of the campaign moves from the pot into your position: the pot
   total drops by that amount.
5. Wait about three minutes. The position starts when the join transaction's
   validity window closes (two minutes), then a one-minute cliff; after that the
   counter grows every second.
6. Click **Leave now**. Your LP comes back, what you earned goes into a
   ContractsLibrary vesting lock (2% fee to Tenure, the rest of the reservation
   back to the sponsor), and the lock releases over ten minutes.
7. Click **Claim** to take what has vested so far. The **Proof** tab links every
   transaction you signed to the preprod explorer.

## Overview

A project that wants deeper liquidity funds a reward pot and lists the LP tokens
it will pay for, each at its own rate, plus a **loyalty curve**: the rate steps
up the longer a member stays (the live campaign pays 1×, then 1.5× after 5
minutes, 2× after 15, 3× after a day). A liquidity provider joins by locking LP
tokens in a position. At that moment the chain moves the largest reward the
position can earn, at the top of the curve, out of the pot and into the
position, so it is reserved: the sponsor cannot take it back.

Joining also mints a **seat** token to the member. Whoever holds the seat can
leave at any time: the LP tokens come back, and the reward for the time actually
stayed (nothing before the cliff) goes into a ContractsLibrary **Linear
Vesting** lock. Whatever was not earned returns to the sponsor. A member who
needs out can instead **sell or give the seat away**, with everything it has
earned and its place on the curve, and the liquidity never leaves the pool.

The sponsor sees what the budget bought: the app's **Campaign results** read
every exit and open position from the chain and show the cost per LP-day, how
much the curve added over the base rate, the average stay, how far up the curve
members got, and how much came back unspent.

The sponsor can retune rates through a ContractsLibrary **Settings** instance.
Every change waits in public for the Settings `apply_delay`, and applies only to
people who join after it: a position keeps the terms it joined at.

- Specification: [`spec/tenure.md`](spec/tenure.md)
- Validators: [`on-chain/validators/position.ak`](on-chain/validators/position.ak),
  [`on-chain/validators/pot.ak`](on-chain/validators/pot.ak)

## Team

| Name | GitHub | Role |
|---|---|---|
| neromtoobad | [@neromtoobad]
| mhiah | [@myacxt] 
(https://github.com/neromtoobad) | Design, validators, off-chain, frontend |

Built with [cardano-init](https://github.com/input-output-hk/cardano-init) for
the Cardano DevX Hackathon (10–13 December 2026).

## Deployed on preprod

A live demo campaign runs on preprod, and the hosted app reads it:
https://tenure-ecru.vercel.app. Its deployment record is
[`frontend/campaigns/preprod.json`](frontend/campaigns/preprod.json).

| What | Script address or policy ID |
|---|---|
| Position validator (locked LP and each member's reserved reward) | [`addr_test1wzeqjfyft68v0ks2mmp07lsf0jlula29qp82n3aml8nyajsg2nz2a`](https://preprod.cardanoscan.io/address/addr_test1wzeqjfyft68v0ks2mmp07lsf0jlula29qp82n3aml8nyajsg2nz2a) |
| Position token policy (two tokens per position: the state token stays in it, the seat goes to the member; both burn on exit) | [`b20924895e8ec7da0adec2ff7e097cbfcff545004ea9c7bbf9e64eca`](https://preprod.cardanoscan.io/tokenPolicy/b20924895e8ec7da0adec2ff7e097cbfcff545004ea9c7bbf9e64eca) |
| Pot validator (the sponsor's unreserved budget) | [`addr_test1wrwrtnu06s2yh3au9ct9z28f93dcn8effmsvy8q038kz8eqtvuess`](https://preprod.cardanoscan.io/address/addr_test1wrwrtnu06s2yh3au9ct9z28f93dcn8effmsvy8q038kz8eqtvuess) |
| Linear Vesting validator, contracts-library (earned reward vesting to members) | [`addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`](https://preprod.cardanoscan.io/address/addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq) |
| Settings validator, contracts-library (the campaign's terms and pending proposal) | [`addr_test1wzsa0k5x24gf2su6pcgpuyyukmpswyuqsfdawx8dkzagt3sqlqxex`](https://preprod.cardanoscan.io/address/addr_test1wzsa0k5x24gf2su6pcgpuyyukmpswyuqsfdawx8dkzagt3sqlqxex) |
| Settings token policy (this campaign's Settings instance) | [`a1d7da86555095439a0e101e109cb6c3071380825bd718edb0ba85c6`](https://preprod.cardanoscan.io/tokenPolicy/a1d7da86555095439a0e101e109cb6c3071380825bd718edb0ba85c6) |
| Demo LP_A, LP_B and REWARD tokens (open policy, test tokens only) | [`d441227553a0f1a965fee7d60a0f724b368dd1bddbc208730fccebcf`](https://preprod.cardanoscan.io/tokenPolicy/d441227553a0f1a965fee7d60a0f724b368dd1bddbc208730fccebcf) |

The campaign's whole life, as preprod transactions:

| Step | Transaction |
|---|---|
| Mint demo LP_A, LP_B and REWARD (earlier, same test policy) | [`b7179035a2…`](https://preprod.cardanoscan.io/transaction/b7179035a24e1f8b63ec6debff95d41f0da56a08d9672ce8faf892ba68343a8a) |
| Launch the campaign (Settings instance, loyalty curve 1× → 1.5× at 5 min → 2× at 15 min → 3× at 1 day) | [`2f4ceb94f6…`](https://preprod.cardanoscan.io/transaction/2f4ceb94f67b87705510da4977dc0162ccdd9bc42e5a52163e3424da7d6a306e) |
| Fund the pot with 4,000,000,000,000 REWARD | [`a1dbcc81aa…`](https://preprod.cardanoscan.io/transaction/a1dbcc81aaef6035b6446b5e26cd45991631db06a172a1c965711b4387788a8e) |
| Join LP_A with 20,000,000,000 LP: state token into the position, seat to the member, top of the curve reserved | [`d7e7fa17e8…`](https://preprod.cardanoscan.io/transaction/d7e7fa17e83021b6fc1244ce3f49cbf2149d348cc7f6071cd65032ba34115c76) |
| Join LP_B with 5,000,000,000 LP | [`07eeb8e34c…`](https://preprod.cardanoscan.io/transaction/07eeb8e34ca73f1e93c11d9c484bce4b3ed70b2558218dfda4497c97308a43f6) |
| Exit LP_A before the cliff: nothing earned, the whole reservation back to the sponsor, state and seat burnt | [`673e978809…`](https://preprod.cardanoscan.io/transaction/673e978809ef22916a87beca64e5bdf3b48aab968aa63c91ce56ce4dd362340b) |
| Send a second (buyer) wallet 20 test ADA for fees | [`44fabc7557…`](https://preprod.cardanoscan.io/transaction/44fabc7557cf36ddb7c24400d9a1ad25a0a84f1ac5c937cc7360a3b3badd61df) |
| **Sell the seat**: the LP_B seat moves to the buyer; the position and its LP stay where they are | [`3f660bd67d…`](https://preprod.cardanoscan.io/transaction/3f660bd67da669312e231d5931c0b05c385172a5d795d9c011c5a518e5c0e14f) |
| **The buyer exits** LP_B past the 1.5× step: 52,572,917 vesting to the buyer, 1,072,916 fee (2%), the rest back to the sponsor | [`fff54ea60b…`](https://preprod.cardanoscan.io/transaction/fff54ea60b9a0523aeca0bf045b08b38b104942f2caa1a73e1f43fc41a8e5126) |
| Join LP_A again (still open, climbing the curve) | [`3cb87a421e…`](https://preprod.cardanoscan.io/transaction/3cb87a421ed2daa014fc25deef65b2c9860eb22fb92146def050dc8f3d8d3dd8) |
| The buyer claims what has vested | [`2e1540152e…`](https://preprod.cardanoscan.io/transaction/2e1540152e0733b4e361b6d03bef17599f0fe5fd5acc33879db0b119a9a9b26f) |

On Dec 13 the same steps went through the hosted app itself, for the demo
video: a browser drove [tenure-ecru.vercel.app](https://tenure-ecru.vercel.app)
and the app built every transaction and had it signed over CIP-30 by the two
test wallets.

| Step, through the hosted app | Transaction |
|---|---|
| Join LP_B with 10,000,000,000 LP | [`fc08ab46eb…`](https://preprod.cardanoscan.io/transaction/fc08ab46eb7229ca95ca3ded4f43f250405b75e79ab6234c7c1cfd796b735411) |
| Join LP_B with 8,000,000,000 LP (the join in the video) | [`38719bf9f0…`](https://preprod.cardanoscan.io/transaction/38719bf9f0dfc5167eca91134d0d30c4ef3dfed3d4cc8d396271f801250a6989) |
| **Sell the seat** of the LP_A position, 17 hours in and earning 2×, to the second wallet | [`d2a67de701…`](https://preprod.cardanoscan.io/transaction/d2a67de7014dc566be2e5a1b74c5196a8e3acecbfd5a5c971a9a7036d4dc3de2) |
| **The new owner leaves** at 2×: the seat's earnings start vesting to them, the 2% fee is paid, the rest goes back to the sponsor | [`3a4762372a…`](https://preprod.cardanoscan.io/transaction/3a4762372af602ea552f5223a3c2adc225ee9c70f626040c71876e20c2317a29) |

## Costs, measured on preprod

Read from the transactions above (fee, size, and the execution units the
scripts used, against the per-transaction limits of 16,384 bytes, 17,500,000
memory and 10,000,000,000 steps):

| Action | Fee (ADA) | Size (bytes) | Memory | Steps | Memory used |
|---|---|---|---|---|---|
| Launch a campaign (Settings mint) | 0.328 | 3,686 | 122,737 | 44,845,068 | 0.7% |
| Fund the pot (2 UTxOs, no script runs) | 0.177 | 499 | – | – | – |
| Join (pot spend + state and seat mint) | 0.630 | 9,018 | 929,533 | 334,775,012 | 5.3% |
| Exit inside the cliff (position spend + pair burn) | 0.452 | 6,170 | 309,020 | 106,216,406 | 1.8% |
| Sell the seat (a plain token transfer, no script runs) | 0.176 | 471 | – | – | – |
| Exit by the seat's buyer, on the curve (+ vesting, fee and refund outputs) | 0.475 | 6,328 | 484,905 | 175,796,135 | 2.8% |
| Claim from vesting (contracts-library) | 0.292 | 2,707 | 206,867 | 79,697,376 | 1.2% |

A member pays about 1.4 ADA in fees for a full join, exit and claim (the seat and the curve added 0.07 ADA to a join). Each Join and
each Exit touches exactly one pot UTxO or one position (invariant T7), so one
pot UTxO admits one join per block; a sponsor spreads load by funding several
pot UTxOs (`just fund <amount> <utxos>`). Most of a Join's size is the two
scripts carried inline; publishing them as reference scripts is the obvious
next saving.

## Security

The full model is in [`spec/tenure.md`](spec/tenure.md) (invariants T1–T10 and
the threat model). In short:

- **Reserved means reserved.** A member's whole reward moves out of the pot into
  their position when they join; no rule lets the sponsor spend a position.
- **No backdating.** A position starts at the join transaction's upper validity
  bound, so nobody is paid for time before they joined.
- **Exit is always open.** Exit reads no Settings, so a pause or a change of
  terms can never keep a member's LP tokens.
- **Your deal is the deal you joined.** Every pricing term is copied into the
  position at join; Settings changes wait out a notice period first.
- **No double satisfaction.** Pot Join and position Exit each allow one script
  input per transaction, and every payout carries its source output reference.
- **Fee and refund are enforced on chain**, not by the frontend.
- **Staying pays more, never less.** The curve may only rise and never drops
  below 1×, so leaving and rejoining restarts at 1× and always earns less than
  staying. The whole curve is reserved at join.
- **The seat is the key.** Only the seat's holder can exit, and a seat burns
  only together with its position, so it can't be thrown away to strand one.

Each invariant and each attack in the threat model has a test that tries it.
Unit tests are in `on-chain/validators/position.test.ak` and `pot.test.ak`,
property tests (generated inputs, a new seed every run) in
`on-chain/validators/properties.test.ak`, and the devnet end-to-end test in
`off-chain/src/contract.integration.test.ts` runs real transactions on a Yaci
devnet: a member sells the seat to a buyer, exits without the seat are refused
(the outsider's and the seller's), three balanced cheating exits fail the
position validator, and the buyer exits and claims:

| Invariant or attack | Tests |
|---|---|
| T1 Reserved means reserved | `join_fails_underfunded`, `join_fails_inflated_max_reward`, `join_reserves_the_top_of_the_curve`, `prop_earned_never_exceeds_reserved` |
| T2 No backdating | `join_fails_backdated` |
| T3 No more than promised | `exit_fails_claiming_more_than_earned`, `exit_after_end_is_capped`, `prop_exit_split_conserves_reward`, `prop_splitting_a_stay_never_pays_more` |
| T4 Exit is always open | `exit_even_while_paused`, `prop_honest_exit_always_accepted` |
| T5 Your deal is the deal you joined | `join_fails_rate_above_listed`, `join_fails_with_shorter_cliff_than_terms`, `exit_fails_vesting_shorter_than_terms` |
| T6 Changes are announced | devnet: propose, wait out `apply_delay`, apply (the library's Settings validator enforces the wait) |
| T7 One pot, one position, one transaction | `pot_join_fails_two_pots_one_continuation`, `pot_join_fails_two_positions`, `exit_fails_two_positions_one_tx` |
| T8 Unique positions | `join_fails_without_seed`, `join_fails_minting_two`, `burn_fails_minting`, `position_name_matches_off_chain` |
| T9 Staying pays more, never less | `curve_pays_more_for_staying`, `exit_on_the_curve_pays_the_boost`, `exit_fails_paying_flat_rate_on_curve`, `join_fails_with_curve_not_copied`, `join_fails_on_falling_curve`, `join_fails_on_curve_below_one`, `join_fails_on_steps_out_of_order`, `join_fails_on_too_many_steps`, `prop_splitting_a_stay_never_pays_more`, `prop_curve_between_flat_and_top`, `prop_falling_curve_refused` |
| T10 The seat is the key | `exit_by_seat_buyer`, `exit_fails_without_burning_seat`, `exit_fails_burning_only_the_seat`, `exit_fails_burning_another_seat`, `exit_fails_vesting_to_other_than_named`, `join_fails_with_seat_inside_position`, `join_fails_without_seat`, `burn_fails_seat_alone`, `burn_fails_state_alone`; devnet: seat sold, the outsider's and the seller's exits refused, the buyer exits |
| Unlisted pool or invented rate | `join_fails_unlisted_pool`, `join_fails_rate_above_listed` |
| Joining late or while paused | `join_fails_after_deadline`, `join_fails_when_paused`; devnet: join after pause is refused |
| Draining the pot through Join | `pot_join_fails_taking_more`, `pot_join_fails_taking_ada`, `pot_join_fails_changing_datum`, `pot_join_fails_without_continuation` |
| Someone else's exit | `exit_fails_without_burning_seat`; devnet as in T10 |
| Keeping the state token | `exit_fails_keeping_token` |
| Paying before the cliff | `exit_before_cliff_pays_nothing`, `prop_nothing_before_the_cliff` |
| Skipping the fee or the sponsor's refund | devnet: three cheating exits; `exit_fails_skipping_fee`, `exit_fails_untagged_fee`, `exit_fails_keeping_sponsor_refund`, `exit_fails_short_refund`, `prop_short_refund_always_refused` |
| Paying the member outside vesting, or short | `exit_fails_without_vesting_lock`, `exit_fails_paying_reward_straight_to_wallet`, `prop_short_member_always_refused` |
| Sponsor withdrawing from the pot | `pot_withdraw_by_sponsor`, `pot_withdraw_fails_by_stranger`, `pot_withdraw_fails_without_settings` |

**Mutation testing.** `on-chain/scripts/mutation-test.py` removes each check
in both validators, one at a time (49 checks plus 12 targeted changes such as
dropping the fee, the cliff, a step of the loyalty curve or the pairing of seat
and state tokens), and runs the whole suite against each mutant. All 61 mutants
are killed: no check is there without a test that fails when it goes. The first
run left 20 alive, and adding the curve and seats left 4 more; the tests added
for them are in `position.test.ak` and `pot.test.ak`. One guard turned out to be
implied by another and was removed (the comment in `burn` says why). CI runs
it on every push.

Known limits are listed in the spec, among them that the contracts-library is
pre-release and not audited.

## What we use from ContractsLibrary

| Library part | What Tenure uses it for | Where |
|---|---|---|
| **Settings** validator and token (Aiken + MeshJS) | Each campaign is one Settings instance holding its terms. Rate changes and pauses go through `propose` then `apply` after `apply_delay` | Launch, propose, apply: [`off-chain/src/settings.ts`](off-chain/src/settings.ts) (`launchParts`, `proposeParts`, `applyParts`, `settingsTypedScript`). Read on chain at Join and Withdraw: [`on-chain/lib/tenure/utils.ak`](on-chain/lib/tenure/utils.ak) (`get_settings_datum`) |
| **Linear Vesting** validator (Aiken + MeshJS) | Every exit pays the member's earned reward into a vesting lock, so rewards release over `vest_duration` instead of being dumped | Lock written and checked at Exit: [`on-chain/validators/position.ak`](on-chain/validators/position.ak) (`VestingDatum`, `VestedAsset`). Lock and claim: [`off-chain/src/contract.ts`](off-chain/src/contract.ts) (`lockParts`, `claimParts`, `vestingScript`) |

Tenure itself only adds what the library does not have: a pot that hands out
reservations, and a position that prices time stayed. Both are parameterised by
the Settings policy, so each campaign gets its own addresses. Tenure is a
working example of two of the library's open "Explore" items:
[#39 Streaming Payments](https://github.com/input-output-hk/contracts-library/issues/39)
(rewards accrue by the second, then stream out through vesting) and
[#42 Emergency Pause](https://github.com/input-output-hk/contracts-library/issues/42)
(pause through Settings, with exits always open).

## What we found building it

Notes on the tooling, for the cardano-init and ContractsLibrary teams:

- **cardano-init carried the whole project.** The blueprint seam meant the
  off-chain library, the frontend and the devnet test never needed to know where
  the validators came from. `CARDANO_INIT_REQUIRE_DEVNET=1` turned the devnet
  smoke test into a real CI gate with one environment variable.
- **Two library versions must move together.** `@contracts-library/meshjs`
  ships the precompiled Settings validator that the Aiken package reads, so
  `contracts-library-aiken` v0.2.0 and `@contracts-library/meshjs` 0.2.0 are
  pinned as a pair (noted in `on-chain/aiken.toml` and `off-chain/src/settings.ts`).
- **Settings holds one typed value.** The typed Settings script only accepts
  `Constr(0, [_])`, so a campaign's terms live inside `CampaignSettings { terms }`
  rather than as the raw datum. It works well once known; an example in the
  library docs would save the first hour.
- **A vesting lock carries no tag.** Two exits naming the same beneficiary with
  identical vesting terms could be satisfied by one lock. Only that beneficiary
  can lose, and Tenure already allows one position per exit, so Tenure accepts
  it (see the spec's limits), but a
  unique field in the library's vesting datum would close it for every
  integrator.
- **MeshJS in a browser bundle.** `@harmoniclabs/cbor` has CommonJS modules that
  require each other in a cycle. Vite's dev server is fine, but the production
  bundle failed with "Class extends value undefined" until
  `commonjsOptions.strictRequires` was set (`frontend/vite.config.ts`).
- **A `fail` property test is weaker than it reads.** In Aiken, a property test
  marked `fail` passes as soon as one generated input fails, so "every short
  refund is refused" has to be written as a normal property that returns
  `!spend(...)` (`on-chain/validators/properties.test.ak`).
- **The provider key cannot reach the browser.** The scaffold's dev-server
  gateway keeps `DEMETER_API_KEY` server-side; hosting meant rewriting those two
  routes as serverless functions (`frontend/api/`). A hosted-gateway recipe in
  the scaffold would make "deploy the frontend" a one-step job.

## Architecture

```
tenure/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── frontend/                   # Vite + React web app (uses the off-chain library)
├── devnet/                     # Yaci DevKit (TypeScript)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Development

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## Run a campaign

One wallet (`MNEMONIC` in `off-chain/.env.local`) plays sponsor, member and fee
key. On a local devnet (`just -f devnet/Justfile dev`) the faucet funds it.

```bash
just -f off-chain/Justfile tokens            # mint demo LP_A, LP_B and REWARD
just -f off-chain/Justfile launch            # Settings with the terms + fund the pot
just -f off-chain/Justfile join A 2000000000 # reward reserved on chain
just -f off-chain/Justfile dev               # status: terms, pot, positions
just -f off-chain/Justfile exit              # LP back, reward vests, fee, refund
just -f off-chain/Justfile claim             # claim what has vested
just -f off-chain/Justfile set-rate A 3000000
just -f off-chain/Justfile pause             # new joins stop; exits still work
just -f off-chain/Justfile withdraw          # sponsor takes the unreserved budget
```

`just test` runs the whole campaign on a throwaway devnet in
[`off-chain/src/contract.integration.test.ts`](off-chain/src/contract.integration.test.ts):
launch, fund, join, an outsider's exit refused, the member's exit (vesting
lock, fee, refund), claim, a rate change through Settings, pause refusing a
join, and withdraw.

The Settings and Linear Vesting validators come precompiled in
`@contracts-library/meshjs`, so they are not in `blueprint/plutus.json`. The
library is pre-release and not audited; its Aiken and npm versions are pinned
together (v0.2.0).

## Frontend

```bash
just frontend      # http://localhost:5178
```

The web app does everything the CLI does, with a browser wallet (Lace, Eternl
or any CIP-30 wallet switched to preprod). It has three tabs: **Earn**,
**Sponsor** and **Proof**.

- **Members** (Earn) see each pool's rate, lock LP tokens, watch the reward accrue by
  the second, see exactly how an exit would split (vests to you, fee, back to
  the sponsor), leave, and claim what has vested.
- **Sponsors** (Sponsor) launch a campaign, add budget, propose new rates or a pause,
  apply the proposal once its notice period has passed, and withdraw what
  members have not reserved.
- **Proof** lists every script address and policy with an explorer link, and
  the transactions signed in this session.
- **Test tokens**: LP_A, LP_B and REWARD are minted under an open policy, so
  anyone with test ADA can try every step.

Every transaction is built by the off-chain library (`tenure-off-chain`, linked
from `off-chain/`). The app reaches the chain through its dev server, which
reads the shared `.env` on every request: a local devnet while
`just -f devnet/Justfile dev` runs (with a "Devnet test wallet" and faucet
button), otherwise Demeter for `CARDANO_NETWORK`. Put `DEMETER_API_KEY` in
`frontend/.env.local` (see `frontend/.env.example`); the key stays in the dev
server and never reaches the browser. The default campaign for a network is
read from `frontend/campaigns/<network>.json`.

**Hosted on preprod:** https://tenure-ecru.vercel.app. On Vercel the same two
gateway routes are serverless functions (`frontend/api/config.ts` and
`frontend/api/chain.ts`, wired up in `frontend/vercel.json`), with
`DEMETER_API_KEY` and `CARDANO_NETWORK` set as Vercel environment variables.
To deploy from `frontend/`: `vercel build --prod && vercel deploy --prebuilt --prod`
(the build runs locally because it needs the off-chain library built from the
blueprint).

| Earn | Sponsor | Proof |
|---|---|---|
| ![Earn tab](docs/screens/earn.png) | ![Sponsor tab](docs/screens/sponsor.png) | ![Proof tab](docs/screens/proof.png) |

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down; `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

On an Apple Silicon Mac without Rosetta, Yaci's default node (an Intel
`cardano-node`) cannot start. Run its native node instead by adding
`nodeMode=yano-only` to `~/.yaci-cli/devkit.properties`. Yano is pre-release:
it can index a transaction under a different hash than the one submitted, so
the off-chain code also counts a transaction as landed once its inputs are
spent (`waitForBuilt` in `off-chain/src/node.ts`).

## Network

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every component reads at runtime. This project is generated for **preview**:

```bash
CARDANO_NETWORK=preview
```
To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task. Public networks also require a [Demeter](https://demeter.run) API key for that network (`DEMETER_API_KEY`) — set it alongside `CARDANO_NETWORK` in `.env`.

## Credits

Tenure is new work for this hackathon: the specification, the `position` and
`pot` validators and their tests, the off-chain transactions, the CLI, the
devnet campaign test and the web app. It stands on this open-source work:

| What | Used for |
|---|---|
| [cardano-init](https://github.com/input-output-hk/cardano-init) | The project scaffold: layout, Justfiles, `AGENTS.md`/`CLAUDE.md`, `devnet/` scripts, `off-chain/scripts/bundle-blueprint.mjs` and the provider wiring in `off-chain/src/node.ts` (extended here) |
| [contracts-library-aiken](https://github.com/input-output-hk/contracts-library-aiken) v0.2.0 | The Settings and Linear Vesting validators that Tenure reads and pays into |
| [@contracts-library/meshjs](https://www.npmjs.com/package/@contracts-library/meshjs) 0.2.0 | Settings launch/propose/apply and vesting lock/claim transaction parts |
| [Aiken](https://aiken-lang.org) and [aiken-lang/stdlib](https://github.com/aiken-lang/stdlib) v4.0.0 | Validator language and standard library |
| [MeshJS](https://meshjs.dev) 2.0.1 | Transaction building, wallets, providers |
| [Yaci DevKit](https://devkit.yaci.xyz) | Local devnet for tests |
| [Demeter](https://demeter.run) | Blockfrost-compatible preprod API |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes), [bech32](https://github.com/bitcoinjs/bech32) | blake2b for position token names; address encoding in the app |
| [React](https://react.dev), [Vite](https://vitejs.dev), [vite-plugin-node-polyfills](https://github.com/davidmyersdev/vite-plugin-node-polyfills) | The web app |
| [General Sans](https://www.fontshare.com/fonts/general-sans) (Indian Type Foundry, ITF Free Font License), [JetBrains Mono](https://www.jetbrains.com/lp/mono/) (SIL OFL) | Fonts |
