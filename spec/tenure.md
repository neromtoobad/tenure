# Tenure protocol

## Overview

A **sponsor** (a token project, a DEX, a treasury programme) pays liquidity
providers to keep their LP tokens in place. The sponsor funds a **pot** with a
reward token and publishes the **terms**: which LP tokens count, the rate each
earns, a cliff, and how long rewards vest after they are paid.

A **member** joins by locking LP tokens in a **position**. When it joins, the
chain moves the largest reward the position can ever earn out of the pot and
into the position. That reward is **reserved**: the sponsor cannot take it back,
and other members cannot use it.

The member can **exit at any time**. The LP tokens go back to the member, and
the position pays for the time actually stayed:

- `earned = amount × rate × (min(now, end) − since) / SCALE`, or `0` if the
  member stayed less than the cliff;
- `earned − fee` goes into a ContractsLibrary **Linear Vesting** lock for the
  member;
- `fee = earned × fee_bps / 10 000` goes to the Tenure fee address;
- the part of the reservation the member did not earn goes back to the sponsor.

The terms live in a ContractsLibrary **Settings** UTxO. The sponsor can change
them, for example to retune a rate, but each change waits in public as
`next` for at least `apply_delay` before it applies. A position copies its
terms at join, so a change applies only to members who join after it.

`SCALE = 86 400 000 000 000`: `rate` is reward base units earned per 1 000 000
LP base units per day (86 400 000 ms).

## Actors

| Actor | Role |
|---|---|
| Sponsor | Launches the Settings instance with the terms, funds and withdraws from the pot, proposes and applies changes to the terms. |
| Member | Joins with LP tokens, exits with them, then claims vested rewards from the library vesting lock. |
| Tenure | Receives `fee_bps` of every reward paid, at a key fixed as a validator parameter. |

## Assets

- **Settings NFT**: minted once by the library's precompiled `settings_typed`
  validator. Its policy and name are parameters of both Tenure validators, so
  one Settings instance is one campaign.
- **Position token**: one per position, under the `position` policy. Its name
  is `blake2b_256(cbor(seed))`, where `seed` is an output reference spent by the
  join transaction, so a name is never minted twice.
- **LP tokens**: any token listed in the terms (for example a Minswap V2 LP
  token).
- **Reward token**: one asset per campaign (ADA or a native token), named in the
  terms.

## Settings value

The library's typed Settings validator accepts only `Constr(0, [_])`, so the
terms sit inside one field:

```
CampaignSettings { terms: CampaignTerms }

CampaignTerms {
  sponsor: VerificationKeyHash,
  reward_policy: PolicyId,
  reward_name: AssetName,
  pools: List<Pool>,            -- Pool { policy, name, rate }
  min_amount: Int,              -- LP base units
  cliff: Int,                   -- ms
  vest_duration: Int,           -- ms, > 0
  recovery_grace: Int,          -- ms, > 0
  join_deadline: Int,           -- POSIX ms
  end: Int,                     -- POSIX ms
  paused: Bool,
}
```

## Validators

### `position` (mint + spend)

Parameters: `settings_policy`, `settings_name`, `vesting_hash` (the library's
precompiled Linear Vesting script), `fee_key` (Tenure's verification key hash),
`fee_bps`.

Datum:

```
PositionDatum {
  owner: VerificationKeyHash,
  sponsor: VerificationKeyHash,
  pool_policy: PolicyId, pool_name: AssetName, amount: Int,
  reward_policy: PolicyId, reward_name: AssetName,
  rate: Int, since: Int, end: Int, cliff: Int,
  vest_duration: Int, recovery_grace: Int,
  max_reward: Int,
}
```

**Mint `Join { seed }`**:

1. The Settings UTxO is a reference input; its terms are not `paused`.
2. The validity range has an upper bound `ub`, and `ub ≤ join_deadline`.
3. Exactly one token of this policy is minted, `+1` of `blake2b_256(cbor(seed))`, and `seed` is spent.
4. Exactly one output holds it. That output is at this script's payment
   credential, has an inline `PositionDatum` and no reference script.
5. The datum copies the terms: `sponsor`, the reward asset, `end`, `cliff`,
   `vest_duration` and `recovery_grace` equal the current terms; the pool is
   listed and `rate` is its listed rate; `amount ≥ min_amount`.
6. `since ≥ ub` (no backdating) and `since < end`.
7. `max_reward = amount × rate × (end − since) / SCALE` and `max_reward > 0`.
8. The output holds at least `amount` of the pool token and at least
   `max_reward` of the reward asset.
9. `owner` signs.

**Mint `Exit`**: every quantity of this policy in the mint is negative.

**Spend `Exit`** (needs no Settings, so pause never traps a member):

1. `owner` signs.
2. This is the only input at this script.
3. The token the spent UTxO holds is burned in this transaction.
4. The validity range has a lower bound `now`.
5. `earned = 0` if `now − since < cliff`, otherwise
   `amount × rate × max(0, min(now, end) − since) / SCALE`.
   `fee = earned × fee_bps / 10 000`, `net = earned − fee`,
   `refund = max_reward − earned`.
6. If `net > 0`: an output at `Script(vesting_hash)` with inline
   `VestingDatum { beneficiary: owner key, locker: sponsor key,
   vesting: [reward_policy, reward_name, net], start_time: now,
   end_time: now + vest_duration, recovery_time: now + vest_duration +
   recovery_grace }` holds at least `net` of the reward asset.
7. If `fee > 0`: an output to `fee_key` holds at least `fee` of the reward
   asset, with the spent output reference as its inline datum.
8. If `refund > 0`: an output to `sponsor` holds at least `refund` of the
   reward asset, with the spent output reference as its inline datum.

Everything else in the position (the LP tokens, the min-ADA) goes where the
owner's transaction sends it.

### `pot` (spend)

Parameters: `settings_policy`, `settings_name`, `position_policy`.

Datum: any. Redeemer: `Join | Withdraw`.

**`Join`**:

1. This is the only input at this script.
2. Exactly one `position_policy` token is minted, and the output holding it
   has a `PositionDatum`.
3. An output at this script carries the same datum as the input, with no reference script.
4. For every asset, `continuing + (max_reward if it is the reward asset) ≥
   spent`. The pot gives up at most the new position's `max_reward`, and only in
   the reward asset.

**`Withdraw`**: the Settings UTxO is a reference input and the terms' `sponsor`
signs.

A sponsor may fund several pot UTxOs, so several members can join in one
block.

## Transactions

| Transaction | Inputs | Reference inputs | Mint | Outputs | Signer |
|---|---|---|---|---|---|
| Launch | sponsor UTxO (seed) | | Settings NFT | Settings UTxO with `CampaignSettings` | sponsor |
| Fund | sponsor UTxOs | | | pot UTxO(s) | sponsor |
| Join | one pot UTxO, member UTxOs (one is `seed`) | Settings | `+1` position | position, pot continuation | member |
| Exit | one position | | `−1` position | LP to member, vesting lock, fee, sponsor refund | member |
| Claim | vesting lock | | | library `claimParts` | member |
| Propose / Apply | Settings UTxO | | | Settings continuation | sponsor |
| Withdraw | pot UTxO(s) | Settings | | anywhere | sponsor |

How the off-chain code (`off-chain/src/contract.ts`) fills these in:

- **Join** is valid from the latest block's time until that time plus 120 s,
  and the position starts (`since`) at that upper bound, so the reward is
  never counted for time before the member joined. The position token is
  named `blake2b_256(cbor(seed))`; a unit test on each side pins the same two
  hashes.
- **Exit** is valid from the latest block's time, which is the `now` the
  validator reads; the vesting lock starts there. The refund goes to the
  sponsor's wallet address as recorded at launch (the validator checks only
  its payment key), so it shows up in the sponsor's wallet.
- **Min-ADA.** The Settings UTxO is launched with 5 ADA plus 0.5 ADA per
  pool, because Propose and Apply keep its value while a pending change
  doubles the datum. A position holds 3 ADA (returned on exit); pot, fee,
  refund and vesting outputs hold 2 ADA.

## Invariants

- **T1 Reserved means reserved.** A position always holds its `max_reward`; no
  rule lets the sponsor spend a position.
- **T2 No backdating.** `since` is at or after the join transaction's upper
  validity bound, so a member is never paid for time before joining.
- **T3 No more than promised.** `earned ≤ max_reward`, because
  `min(now, end) − since ≤ end − since`.
- **T4 Exit is always open.** Exit reads no Settings, so neither pause nor a
  change of terms can keep a member's LP tokens.
- **T5 Your deal is the deal you joined.** Every term that prices a position is
  copied into its datum at join; later Settings changes do not reach it.
- **T6 Changes are announced.** The library's Settings validator makes every
  change wait as `next` for at least `apply_delay`.
- **T7 One pot, one position, one transaction.** Pot Join and position Exit
  each allow exactly one input at their script, so one continuing output or
  one payout cannot satisfy two inputs.
- **T8 Unique positions.** A position name is derived from a spent output
  reference, so it is minted once.

## Threat model

Defended:

- **Backdated join**: refused by T2.
- **Unlisted pool or invented rate**: refused by Join rule 5.
- **Joining after the deadline or while paused**: refused by Join rules 1–2.
- **Underfunded position**: refused by Join rules 7–8.
- **Draining the pot through Join**: refused by pot Join rule 4.
- **Two pots, one continuation**: refused by pot Join rule 1.
- **Someone else's exit**: refused by Exit rule 1.
- **Keeping the token after exit**: refused by Exit rule 3.
- **Paying before the cliff**: rule 5 sets `earned = 0`, and the whole
  reservation goes back to the sponsor.
- **Skipping the fee, or the sponsor's refund**: refused by Exit rules 7–8. The output-reference datum stops one output paying for two exits from different campaigns.
- **Sponsor taking reserved rewards**: no rule lets it (T1).

Assumptions and limits:

- **Join contention.** Each Join spends a pot UTxO, so a pot UTxO admits one
  join per block. Sponsors fund several pot UTxOs to spread the load.
- **Vesting lock shared by one owner's two exits.** Two exits from different
  campaigns, signed by the same owner with identical vesting terms, could be
  satisfied by one lock. Only that owner loses, and the owner signed both.
- **A member who never exits** keeps their reservation locked in their own
  position. The reward stops growing at `end`.
- **The stake credential of a position output** is the member's choice.
- **The pot accepts any datum,** and anyone can add to it. Only the sponsor
  withdraws.
- **ContractsLibrary is pre-release and not audited.** Tenure inherits its
  Settings and Linear Vesting.
