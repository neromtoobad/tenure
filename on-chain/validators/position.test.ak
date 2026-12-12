//// Position tests: every Join and Exit rule in spec/tenure.md, and the
//// attacks each one must stop.

use cardano/address
use cardano/assets.{add, from_asset, from_lovelace}
use cardano/transaction.{Output, OutputReference, Transaction}
use position
use tenure/fixtures.{
  amount, day, exit_outputs, exit_tx, fee_bps, fee_key, join_tx, join_upper,
  lp_a, lp_b, lp_policy, owner, position_datum, position_output, position_policy,
  position_token, position_value, reward_name, reward_policy, seed,
  settings_name, settings_policy, sponsor, stranger, t0, tagged_output, terms,
  vesting_hash, vesting_output,
}
use tenure/types.{Burn, CampaignTerms, Exit, Join, Pool, PositionDatum}
use tenure/utils

fn mint(tx: Transaction) -> Bool {
  position.position.mint(
    settings_policy,
    settings_name,
    vesting_hash,
    fee_key,
    fee_bps,
    Join { seed: seed() },
    position_policy,
    tx,
  )
}

fn spend(d: PositionDatum, tx: Transaction) -> Bool {
  position.position.spend(
    settings_policy,
    settings_name,
    vesting_hash,
    fee_key,
    fee_bps,
    Some(d),
    Exit,
    fixtures.oref(1),
    tx,
  )
}

fn honest_join() -> Transaction {
  let d = position_datum(join_upper)
  join_tx(d, position_output(d, position_value(d)), terms())
}

// ------------------------------------------------------------------ Join

test join_ok() {
  mint(honest_join())
}

test join_reserves_thirty_days_of_reward() {
  // 1 000 LP at 1 000 000 per million LP per day, for 30 days less 60 s.
  let d = position_datum(join_upper)
  d.max_reward == utils.reward_for(amount, 1_000_000, 30 * day - 60_000) && d.max_reward == 29_999_305_555
}

test join_other_pool_at_its_own_rate() {
  let d = PositionDatum {
    ..position_datum(join_upper),
    pool_name: lp_b,
    rate: 2_000_000,
    max_reward: utils.reward_for(amount, 2_000_000, 30 * day - 60_000),
  }
  let value = from_lovelace(2_000_000)
    |> add(lp_policy, lp_b, amount)
    |> add(reward_policy, reward_name, d.max_reward)
    |> add(position_policy, position_token(), 1)
  mint(join_tx(d, position_output(d, value), terms()))
}

test join_fails_backdated() fail {
  // `since` before the upper bound: paid for time before joining.
  let d = position_datum(t0)
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_rate_above_listed() fail {
  let d = PositionDatum { ..position_datum(join_upper), rate: 5_000_000 }
  let d = PositionDatum {
    ..d,
    max_reward: utils.reward_for(amount, 5_000_000, d.end - d.since),
  }
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_unlisted_pool() fail {
  let d = PositionDatum { ..position_datum(join_upper), pool_name: "LP_FAKE" }
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_when_paused() fail {
  let d = position_datum(join_upper)
  mint(
    join_tx(
      d,
      position_output(d, position_value(d)),
      CampaignTerms { ..terms(), paused: True },
    ),
  )
}

test join_fails_after_deadline() fail {
  let d = position_datum(join_upper)
  mint(
    join_tx(
      d,
      position_output(d, position_value(d)),
      CampaignTerms { ..terms(), join_deadline: t0 },
    ),
  )
}

test join_fails_underfunded() fail {
  // The position claims a reward it does not hold.
  let d = position_datum(join_upper)
  let value = position_value(d) |> add(reward_policy, reward_name, -1)
  mint(join_tx(d, position_output(d, value), terms()))
}

test join_fails_inflated_max_reward() fail {
  let d = PositionDatum { ..position_datum(join_upper), max_reward: 1 }
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_missing_lp() fail {
  let d = position_datum(join_upper)
  let value = position_value(d) |> add(lp_policy, lp_a, -1)
  mint(join_tx(d, position_output(d, value), terms()))
}

test join_fails_below_minimum() fail {
  let d = PositionDatum { ..position_datum(join_upper), amount: 99 }
  let d = PositionDatum {
    ..d,
    max_reward: utils.reward_for(99, 1_000_000, d.end - d.since),
  }
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_with_shorter_cliff_than_terms() fail {
  let d = PositionDatum { ..position_datum(join_upper), cliff: 0 }
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_with_other_sponsor() fail {
  // A refund address the sponsor never named.
  let d = PositionDatum { ..position_datum(join_upper), sponsor: stranger }
  mint(join_tx(d, position_output(d, position_value(d)), terms()))
}

test join_fails_without_owner_signature() fail {
  let tx = Transaction { ..honest_join(), extra_signatories: [stranger] }
  mint(tx)
}

test join_fails_without_settings() fail {
  mint(Transaction { ..honest_join(), reference_inputs: [] })
}

test join_fails_minting_two() fail {
  mint(
    Transaction {
      ..honest_join(),
      mint: from_asset(position_policy, position_token(), 2),
    },
  )
}

test join_fails_without_seed() fail {
  mint(Transaction { ..honest_join(), inputs: [] })
}

test join_fails_outside_script() fail {
  let d = position_datum(join_upper)
  let out = Output {
    ..position_output(d, position_value(d)),
    address: address.from_verification_key(owner),
  }
  mint(join_tx(d, out, terms()))
}

test burn_ok() {
  position.position.mint(
    settings_policy,
    settings_name,
    vesting_hash,
    fee_key,
    fee_bps,
    Burn,
    position_policy,
    Transaction {
      ..transaction.placeholder,
      mint: from_asset(position_policy, position_token(), -1),
    },
  )
}

test burn_fails_minting() fail {
  position.position.mint(
    settings_policy,
    settings_name,
    vesting_hash,
    fee_key,
    fee_bps,
    Burn,
    position_policy,
    Transaction {
      ..transaction.placeholder,
      mint: from_asset(position_policy, position_token(), 1),
    },
  )
}

// ------------------------------------------------------------------ Exit

fn honest_exit(at: Int) -> Bool {
  let d = position_datum(join_upper)
  spend(d, exit_tx(d, at, exit_outputs(d, at)))
}

test exit_half_way() {
  honest_exit(join_upper + 15 * day)
}

test exit_half_way_pays_what_was_stayed() {
  // 15 days of 1e9 a day: 15e9 earned, 2% fee, half the reservation back.
  let d = position_datum(join_upper)
  let earned = utils.earned(d, join_upper + 15 * day)
  earned == 15_000_000_000 && earned * fee_bps / 10_000 == 300_000_000
}

test exit_before_cliff_pays_nothing() {
  let d = position_datum(join_upper)
  utils.earned(d, join_upper + day - 1) == 0 && honest_exit(
    join_upper + day - 1,
  )
}

test exit_after_end_is_capped() {
  let d = position_datum(join_upper)
  utils.earned(d, d.end + 90 * day) == d.max_reward && honest_exit(
    d.end + 90 * day,
  )
}

test exit_even_while_paused() {
  // Exit reads no Settings: no reference input at all.
  honest_exit(join_upper + 5 * day)
}

test exit_fails_without_owner() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  spend(
    d,
    Transaction {
      ..exit_tx(d, now, exit_outputs(d, now)),
      extra_signatories: [stranger],
    },
  )
}

test exit_fails_keeping_token() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  spend(
    d,
    Transaction { ..exit_tx(d, now, exit_outputs(d, now)), mint: assets.zero },
  )
}

test exit_fails_without_vesting_lock() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, _vest, fee, refund] = exit_outputs(d, now)
  spend(d, exit_tx(d, now, [lp, fee, refund]))
}

test exit_fails_paying_reward_straight_to_wallet() fail {
  // The earned reward must vest, not go to the member's wallet.
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, _vest, fee, refund] = exit_outputs(d, now)
  spend(
    d,
    exit_tx(d, now, [lp, tagged_output(owner, 14_700_000_000), fee, refund]),
  )
}

test exit_fails_vesting_shorter_than_terms() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, _vest, fee, refund] = exit_outputs(d, now)
  let quick = PositionDatum { ..d, vest_duration: 1 }
  spend(
    d,
    exit_tx(
      d,
      now,
      [lp, vesting_output(quick, now, 14_700_000_000), fee, refund],
    ),
  )
}

test exit_fails_skipping_fee() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, _fee, refund] = exit_outputs(d, now)
  spend(d, exit_tx(d, now, [lp, vest, refund]))
}

test exit_fails_untagged_fee() fail {
  // A fee output without this position's tag could pay for another exit.
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, refund] = exit_outputs(d, now)
  spend(
    d,
    exit_tx(
      d,
      now,
      [lp, vest, Output { ..fee, datum: transaction.NoDatum }, refund],
    ),
  )
}

test exit_fails_keeping_sponsor_refund() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, _refund] = exit_outputs(d, now)
  spend(d, exit_tx(d, now, [lp, vest, fee]))
}

test exit_fails_short_refund() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, _refund] = exit_outputs(d, now)
  let refund = d.max_reward - utils.earned(d, now)
  spend(d, exit_tx(d, now, [lp, vest, fee, tagged_output(sponsor, refund - 1)]))
}

test exit_fails_claiming_more_than_earned() fail {
  // Vest the whole reservation after half the time.
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, _vest, fee, _refund] = exit_outputs(d, now)
  spend(d, exit_tx(d, now, [lp, vesting_output(d, now, d.max_reward), fee]))
}

test exit_fails_without_lower_bound() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  spend(
    d,
    Transaction {
      ..exit_tx(d, now, exit_outputs(d, now)),
      validity_range: fixtures.open_range(),
    },
  )
}

test exit_fails_two_positions_one_tx() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  let tx = exit_tx(d, now, exit_outputs(d, now))
  let second = transaction.Input {
    ..fixtures.position_input(d),
    output_reference: fixtures.oref(2),
  }
  spend(d, Transaction { ..tx, inputs: [fixtures.position_input(d), second] })
}

// The off-chain code derives the same names (off-chain/src/terms.test.ts).
test position_name_matches_off_chain() {
  let other = OutputReference {
    transaction_id: #"abababababababababababababababababababababababababababababababab",
    output_index: 300,
  }
  and {
    utils.position_name(seed()) == #"a2e5e227858e84f1a8f9b0c1246e6cbc9336d707d43ba43d0e1cb7c51c45f4c9",
    utils.position_name(other) == #"98c4a4b5684c97aa8739d71fd193f330ad94f68c8690d72eb523eeba2f890fc0",
  }
}

// ------------------------------------------- found by mutation testing
// Each test below is the only one that fails when one Join or Exit check is
// removed (on-chain/scripts/mutation-test.py).

/// A join under `t` whose position copies `t` and is priced by it.
fn join_under(t: CampaignTerms, d: PositionDatum) -> Transaction {
  join_tx(d, position_output(d, position_value(d)), t)
}

/// The standard position, re-priced for a changed datum.
fn repriced(d: PositionDatum) -> PositionDatum {
  PositionDatum {
    ..d,
    max_reward: utils.reward_for(d.amount, d.rate, d.end - d.since),
  }
}

test join_fails_minting_another_name() fail {
  // The output holds the expected position token, but the mint is another.
  let tx = honest_join()
  mint(Transaction { ..tx, mint: from_asset(position_policy, "other", 1) })
}

test join_fails_position_holding_two_tokens() fail {
  let d = position_datum(join_upper)
  let value = position_value(d) |> add(position_policy, position_token(), 1)
  mint(join_tx(d, position_output(d, value), terms()))
}

test join_fails_with_reference_script() fail {
  let d = position_datum(join_upper)
  let out = Output {
    ..position_output(d, position_value(d)),
    reference_script: Some(position_policy),
  }
  mint(join_tx(d, out, terms()))
}

test join_fails_with_other_reward_policy() fail {
  let other = #"abababababababababababababababababababababababababababab"
  let d = PositionDatum { ..position_datum(join_upper), reward_policy: other }
  mint(join_under(terms(), d))
}

test join_fails_with_other_reward_name() fail {
  let d = PositionDatum { ..position_datum(join_upper), reward_name: "OTHER" }
  mint(join_under(terms(), d))
}

test join_fails_with_later_end() fail {
  let d = repriced(
    PositionDatum { ..position_datum(join_upper), end: terms().end + day },
  )
  mint(join_under(terms(), d))
}

test join_fails_with_longer_vesting_than_terms() fail {
  let d = PositionDatum {
    ..position_datum(join_upper),
    vest_duration: terms().vest_duration + 1,
  }
  mint(join_under(terms(), d))
}

test join_fails_with_other_recovery_grace() fail {
  let d = PositionDatum {
    ..position_datum(join_upper),
    recovery_grace: terms().recovery_grace + 1,
  }
  mint(join_under(terms(), d))
}

test join_fails_when_reward_is_the_lp_token() fail {
  // Paying LP_A for locking LP_A would let a position count its own reward.
  let t = CampaignTerms {
    ..terms(),
    reward_policy: lp_policy,
    reward_name: lp_a,
  }
  let d = PositionDatum {
    ..position_datum(join_upper),
    reward_policy: lp_policy,
    reward_name: lp_a,
  }
  mint(join_under(t, d))
}

test join_fails_with_negative_cliff() fail {
  let t = CampaignTerms { ..terms(), cliff: -1 }
  let d = PositionDatum { ..position_datum(join_upper), cliff: -1 }
  mint(join_under(t, d))
}

test join_fails_without_vesting_period() fail {
  let t = CampaignTerms { ..terms(), vest_duration: 0 }
  let d = PositionDatum { ..position_datum(join_upper), vest_duration: 0 }
  mint(join_under(t, d))
}

test join_fails_without_recovery_grace() fail {
  let t = CampaignTerms { ..terms(), recovery_grace: 0 }
  let d = PositionDatum { ..position_datum(join_upper), recovery_grace: 0 }
  mint(join_under(t, d))
}

test join_fails_when_reward_rounds_to_zero() fail {
  // One unit at the lowest rate earns less than one reward unit.
  let t = CampaignTerms {
    ..terms(),
    min_amount: 1,
    pools: [Pool(lp_policy, lp_a, 1)],
  }
  let d = repriced(
    PositionDatum { ..position_datum(join_upper), amount: 1, rate: 1 },
  )
  d.max_reward == 0 && mint(join_under(t, d))
}

test join_fails_negative_amount_under_negative_rate() fail {
  // A misconfigured campaign (negative rate and minimum) must still refuse a
  // negative amount, whose reward would come out positive.
  let t = CampaignTerms {
    ..terms(),
    min_amount: -100,
    pools: [Pool(lp_policy, lp_a, -1_000_000)],
  }
  let d = repriced(
    PositionDatum { ..position_datum(join_upper), amount: -1, rate: -1_000_000 },
  )
  d.max_reward > 0 && mint(join_under(t, d))
}

test join_fails_starting_after_end_under_negative_rate() fail {
  // Same misconfiguration: a start after the end must still be refused.
  let t = CampaignTerms {
    ..terms(),
    pools: [Pool(lp_policy, lp_a, -1_000_000)],
  }
  let d = repriced(
    PositionDatum { ..position_datum(terms().end + day), rate: -1_000_000 },
  )
  d.max_reward > 0 && mint(
    join_tx(
      d,
      position_output(d, position_value(d)),
      CampaignTerms { ..t, join_deadline: terms().end + 2 * day },
    ),
  )
}

test exit_fails_vesting_lock_at_another_script() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, refund] = exit_outputs(d, now)
  let elsewhere = Output {
    ..vest,
    address: address.from_script(fixtures.pot_hash),
  }
  spend(d, exit_tx(d, now, [lp, elsewhere, fee, refund]))
}

test exit_fails_vesting_lock_holding_less_than_its_datum() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, refund] = exit_outputs(d, now)
  let short = Output {
    ..vest,
    value: add(vest.value, reward_policy, reward_name, -1),
  }
  spend(d, exit_tx(d, now, [lp, short, fee, refund]))
}

test exit_fails_short_fee() fail {
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, refund] = exit_outputs(d, now)
  let short = Output {
    ..fee,
    value: add(fee.value, reward_policy, reward_name, -1),
  }
  spend(d, exit_tx(d, now, [lp, vest, short, refund]))
}

test exit_fails_untagged_refund() fail {
  // A refund without this position's tag could pay for another exit.
  let d = position_datum(join_upper)
  let now = join_upper + 15 * day
  expect [lp, vest, fee, refund] = exit_outputs(d, now)
  spend(
    d,
    exit_tx(
      d,
      now,
      [lp, vest, fee, Output { ..refund, datum: transaction.NoDatum }],
    ),
  )
}
