# Tenure

**Liquidity campaigns on Cardano that pay people for staying.**

## Overview

A project that wants deeper liquidity funds a reward pot and lists the LP tokens
it will pay for, each at its own rate. A liquidity provider joins by locking LP
tokens in a position. At that moment the chain moves the largest reward the
position can earn out of the pot and into the position, so it is reserved: the
sponsor cannot take it back.

The provider can leave at any time. The LP tokens come back, and the reward for
the time actually stayed (nothing before the cliff) goes into a ContractsLibrary
**Linear Vesting** lock. Whatever was not earned returns to the sponsor.

The sponsor can retune rates through a ContractsLibrary **Settings** instance.
Every change waits in public for the Settings `apply_delay`, and applies only to
people who join after it: a position keeps the terms it joined at.

- Specification: [`spec/tenure.md`](spec/tenure.md)
- Validators: [`on-chain/validators/position.ak`](on-chain/validators/position.ak),
  [`on-chain/validators/pot.ak`](on-chain/validators/pot.ak)

## Team

| Name | GitHub | Role |
|---|---|---|
| neromtoobad | [@neromtoobad](https://github.com/neromtoobad) | Design, validators, off-chain, frontend |

Built with [cardano-init](https://github.com/input-output-hk/cardano-init) for
the Cardano DevX Hackathon (10–13 December 2026).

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
