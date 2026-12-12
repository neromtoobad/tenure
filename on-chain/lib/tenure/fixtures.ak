//// Test fixtures for Tenure's validators: one campaign, one member, and
//// builders for Join and Exit transactions. Used only by *.test.ak.

use aiken/interval.{
  Finite, Interval, IntervalBound, NegativeInfinity, PositiveInfinity,
}
use cardano/address
use cardano/assets.{Assets, add, from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use tenure/types.{Boost,
  CampaignSettings, CampaignTerms, Pool, PositionDatum} as tenure_types
use tenure/utils

pub const settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const settings_name = "settings"

/// The library's precompiled Linear Vesting script.
pub const vesting_hash =
  #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

pub const fee_key = #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefe"

pub const fee_bps = 200

pub const sponsor = #"5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b"

pub const owner = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

pub const stranger = #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"

pub const position_policy =
  #"abababababababababababababababababababababababababababab"

pub const pot_hash = #"70707070707070707070707070707070707070707070707070707070"

pub const lp_policy =
  #"1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b"

pub const lp_a = "LP_A"

pub const lp_b = "LP_B"

pub const reward_policy =
  #"2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e"

pub const reward_name = "REWARD"

pub const day = 86_400_000

/// Campaign start (POSIX ms).
pub const t0 = 1_800_000_000_000

/// 1 000 LP tokens of 6 decimals.
pub const amount = 1_000_000_000

pub fn terms() -> CampaignTerms {
  CampaignTerms {
    sponsor,
    reward_policy,
    reward_name,
    pools: [Pool(lp_policy, lp_a, 1_000_000), Pool(lp_policy, lp_b, 2_000_000)],
    min_amount: 100,
    // 1x for ten days, 1.5x from day 10, 2x from day 20.
    boosts: [Boost(10 * day, 15_000), Boost(20 * day, 20_000)],
    cliff: day,
    vest_duration: 30 * day,
    recovery_grace: 7 * day,
    join_deadline: t0 + 10 * day,
    end: t0 + 30 * day,
    paused: False,
  }
}

pub fn settings_input(terms: CampaignTerms) -> Input {
  let current: Data = CampaignSettings { terms }
  Input {
    output_reference: oref(9),
    output: Output {
      address: address.from_script(settings_policy),
      value: from_lovelace(2_000_000) |> add(settings_policy, settings_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

pub fn oref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn wallet_input(
  ref: OutputReference,
  key: ByteArray,
  value: Assets,
) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: address.from_verification_key(key),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn range(lower: Int, upper: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lower), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: Finite(upper),
      is_inclusive: False,
    },
  }
}

pub fn open_range() -> Interval {
  Interval {
    lower_bound: IntervalBound {
      bound_type: NegativeInfinity,
      is_inclusive: True,
    },
    upper_bound: IntervalBound {
      bound_type: PositiveInfinity,
      is_inclusive: True,
    },
  }
}

/// The seed spent by the standard join.
pub fn seed() -> OutputReference {
  oref(0)
}

/// The standard position's state token, which stays inside it.
pub fn position_token() -> ByteArray {
  utils.state_name(utils.position_id(seed()))
}

/// The standard position's seat token, which the member holds.
pub fn seat_token() -> ByteArray {
  utils.seat_name(utils.position_id(seed()))
}

/// Where the member keeps the seat.
pub fn seat_output() -> Output {
  Output {
    address: address.from_verification_key(owner),
    value: from_lovelace(1_500_000) |> add(position_policy, seat_token(), 1),
    datum: NoDatum,
    reference_script: None,
  }
}

/// A position joining LP_A at `since` under the standard terms.
pub fn position_datum(since: Int) -> PositionDatum {
  let t = terms()
  PositionDatum {
    sponsor,
    pool_policy: lp_policy,
    pool_name: lp_a,
    amount,
    reward_policy,
    reward_name,
    rate: 1_000_000,
    boosts: t.boosts,
    since,
    end: t.end,
    cliff: t.cliff,
    vest_duration: t.vest_duration,
    recovery_grace: t.recovery_grace,
    max_reward: utils.reward_for(amount, 1_000_000, t.boosts, t.end - since),
  }
}

/// What a position UTxO holds: min-ADA, the LP, the reserved reward, the token.
pub fn position_value(d: PositionDatum) -> Assets {
  from_lovelace(2_000_000)
    |> add(d.pool_policy, d.pool_name, d.amount)
    |> add(d.reward_policy, d.reward_name, d.max_reward)
    |> add(position_policy, position_token(), 1)
}

pub fn position_output(d: PositionDatum, value: Assets) -> Output {
  Output {
    address: address.from_script(position_policy),
    value,
    datum: InlineDatum(d),
    reference_script: None,
  }
}

/// The standard join: valid from t0 to t0 + 60 s, position starts at its
/// upper bound.
pub const join_upper = t0 + 60_000

pub fn join_tx(_d: PositionDatum, out: Output, settings: CampaignTerms) {
  Transaction {
    ..placeholder,
    inputs: [
      wallet_input(
        seed(),
        owner,
        from_lovelace(10_000_000) |> add(lp_policy, lp_a, amount),
      ),
    ],
    reference_inputs: [settings_input(settings)],
    outputs: [out, seat_output()],
    mint: from_asset(position_policy, position_token(), 1)
      |> add(position_policy, seat_token(), 1),
    validity_range: range(t0, join_upper),
    extra_signatories: [],
  }
}

pub fn position_input(d: PositionDatum) -> Input {
  Input {
    output_reference: oref(1),
    output: position_output(d, position_value(d)),
  }
}

pub fn vesting_output(d: PositionDatum, now: Int, net: Int) -> Output {
  let lock = VestingDatum {
    beneficiary: address.VerificationKey(owner),
    locker: address.VerificationKey(d.sponsor),
    vesting: [VestedAsset(d.reward_policy, d.reward_name, net)],
    start_time: now,
    end_time: now + d.vest_duration,
    recovery_time: now + d.vest_duration + d.recovery_grace,
  }
  Output {
    address: address.from_script(vesting_hash),
    value: from_lovelace(2_000_000) |> add(d.reward_policy, d.reward_name, net),
    datum: InlineDatum(lock),
    reference_script: None,
  }
}

/// A key output tagged with the spent position's output reference.
pub fn tagged_output(key: ByteArray, quantity: Int) -> Output {
  let tag: Data = oref(1)
  Output {
    address: address.from_verification_key(key),
    value: from_lovelace(1_500_000) |> add(reward_policy, reward_name, quantity),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

/// The honest exit at `now`, with every payout it owes.
pub fn exit_outputs(d: PositionDatum, now: Int) -> List<Output> {
  let earned = utils.earned(d, now)
  let fee = earned * fee_bps / 10_000
  let net = earned - fee
  let refund = d.max_reward - earned
  let lp_back = Output {
    address: address.from_verification_key(owner),
    value: from_lovelace(2_000_000) |> add(d.pool_policy, d.pool_name, d.amount),
    datum: NoDatum,
    reference_script: None,
  }
  [
    lp_back,
    vesting_output(d, now, net),
    tagged_output(fee_key, fee),
    tagged_output(d.sponsor, refund),
  ]
}

pub fn exit_tx(d: PositionDatum, now: Int, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [position_input(d), seat_input()],
    outputs,
    mint: from_asset(position_policy, position_token(), -1)
      |> add(position_policy, seat_token(), -1),
    validity_range: range(now, now + 60_000),
    extra_signatories: [owner],
  }
}

/// The member's wallet UTxO holding the seat.
pub fn seat_input() -> Input {
  Input { output_reference: oref(2), output: seat_output() }
}

/// A pot UTxO holding `budget` of the reward token.
pub fn pot_input(ref: OutputReference, budget: Int) -> Input {
  Input { output_reference: ref, output: pot_output(budget) }
}

pub fn pot_output(budget: Int) -> Output {
  let datum: Data = Void
  Output {
    address: address.from_script(pot_hash),
    value: from_lovelace(2_000_000) |> add(reward_policy, reward_name, budget),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}
