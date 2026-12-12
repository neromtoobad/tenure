//// Property tests: the reward maths and the Exit rule, checked over
//// generated inputs instead of hand-picked ones. Each property names the
//// spec invariant (spec/tenure.md) it backs.

use aiken/collection/list
use aiken/fuzz
use position
use tenure/fixtures.{
  exit_outputs, exit_tx, fee_bps, fee_key, lp_a, lp_policy, owner, reward_name,
  reward_policy, settings_name, settings_policy, sponsor, tagged_output,
  vesting_hash,
}
use tenure/types.{Boost, Exit, PositionDatum}
use tenure/utils

const day = 86_400_000

const since0 = 1_800_000_000_000

/// A position with a random size, rate, cliff and length.
/// A loyalty curve the validators accept: none, one or two rising steps.
fn any_curve() -> Fuzzer<List<Boost>> {
  fuzz.map2(
    fuzz.tuple3(
      fuzz.int_between(0, 2),
      fuzz.int_between(1, 200 * day),
      fuzz.int_between(1, 200 * day),
    ),
    fuzz.tuple(fuzz.int_between(0, 30_000), fuzz.int_between(0, 30_000)),
    fn((steps, first, gap), (up1, up2)) {
      let one = Boost(first, 10_000 + up1)
      let two = Boost(first + gap, 10_000 + up1 + up2)
      if steps == 0 {
        []
      } else if steps == 1 {
        [one]
      } else {
        [one, two]
      }
    },
  )
}

/// A position with a random size, rate, curve, cliff and length.
fn any_position() -> Fuzzer<PositionDatum> {
  fuzz.and_then(any_curve(), fn(boosts) { position_on(boosts) })
}

fn position_on(boosts: List<Boost>) -> Fuzzer<PositionDatum> {
  fuzz.map4(
    fuzz.int_between(100, 1_000_000_000_000_000),
    fuzz.int_between(1, 10_000_000_000),
    fuzz.int_between(0, 7 * day),
    fuzz.int_between(day, 365 * day),
    fn(amount, rate, cliff, length) {
      PositionDatum {
        sponsor,
        pool_policy: lp_policy,
        pool_name: lp_a,
        amount,
        reward_policy,
        reward_name,
        rate,
        boosts,
        since: since0,
        end: since0 + length,
        cliff,
        vest_duration: 30 * day,
        recovery_grace: 7 * day,
        max_reward: utils.reward_for(amount, rate, boosts, length),
      }
    },
  )
}

/// A position and a moment anywhere from before it starts to well after it ends.
fn position_and_time() -> Fuzzer<(PositionDatum, Int)> {
  fuzz.and_then(
    any_position(),
    fn(d) {
      fuzz.map(
        fuzz.int_between(d.since - day, d.end + 30 * day),
        fn(now) { (d, now) },
      )
    },
  )
}

/// Two moments, in order.
fn position_and_two_times() -> Fuzzer<(PositionDatum, Int, Int)> {
  fuzz.and_then(
    position_and_time(),
    fn((d, a)) {
      fuzz.map(fuzz.int_between(a, d.end + 30 * day), fn(b) { (d, a, b) })
    },
  )
}

fn spend(d: PositionDatum, tx) -> Bool {
  position.position.spend(
    settings_policy,
    settings_name,
    vesting_hash,
    fee_key,
    fee_bps,
    Some(d),
    Exit { beneficiary: owner },
    fixtures.oref(1),
    tx,
  )
}

// T1: a position never earns more than the reward reserved for it at join.
test prop_earned_never_exceeds_reserved(input via position_and_time()) {
  let (d, now) = input
  let earned = utils.earned(d, now)
  earned >= 0 && earned <= d.max_reward
}

// Earnings only grow with time: leaving later never pays less.
test prop_earned_never_decreases(input via position_and_two_times()) {
  let (d, a, b) = input
  utils.earned(d, a) <= utils.earned(d, b)
}

// Cliff: nothing is earned before it.
test prop_nothing_before_the_cliff(input via position_and_time()) {
  let (d, now) = input
  if now - d.since < d.cliff {
    utils.earned(d, now) == 0
  } else {
    True
  }
}

// Once both the end and the cliff have passed, the whole reservation is
// earned (a cliff may outlast the campaign; the reward then waits for it).
test prop_full_reward_after_end_and_cliff(d via any_position()) {
  let after = if d.since + d.cliff > d.end {
    d.since + d.cliff
  } else {
    d.end
  }
  utils.earned(d, after) == d.max_reward
}

// T3: the Exit split conserves the reservation. Member + fee + sponsor
// refund add up exactly, none is negative, and the fee is 2% rounded down.
test prop_exit_split_conserves_reward(input via position_and_time()) {
  let (d, now) = input
  let earned = utils.earned(d, now)
  let fee = earned * fee_bps / 10_000
  let net = earned - fee
  let refund = d.max_reward - earned
  and {
    net + fee + refund == d.max_reward,
    net >= 0,
    fee >= 0,
    refund >= 0,
    fee <= earned / 50,
  }
}

// Splitting a stay into two never earns more than staying once, so exiting
// and rejoining is never a way to round up rewards.
fn two_stays() -> Fuzzer<(List<Boost>, Int, Int, Int, Int)> {
  fuzz.and_then(
    any_curve(),
    fn(boosts) {
      fuzz.map4(
        fuzz.int_between(1, 1_000_000_000_000_000),
        fuzz.int_between(1, 10_000_000_000),
        fuzz.int_between(0, 365 * day),
        fuzz.int_between(0, 365 * day),
        fn(amount, rate, first, second) {
          (boosts, amount, rate, first, second)
        },
      )
    },
  )
}

// On a rising curve a fresh stay starts again at 1x, so leaving and
// rejoining earns less than staying.
test prop_splitting_a_stay_never_pays_more(input via two_stays()) {
  let (boosts, amount, rate, first, second) = input
  let reward = fn(duration) { utils.reward_for(amount, rate, boosts, duration) }
  reward(first) + reward(second) <= reward(first + second)
}

// T9: the curve only ever adds: a position earns at least the flat rate and
// at most the top step's multiple of it.
test prop_curve_between_flat_and_top(input via two_stays()) {
  let (boosts, amount, rate, duration, _) = input
  let flat = utils.reward_for(amount, rate, [], duration)
  let top = when list.last(boosts) is {
    Some(step) -> step.bps
    None -> 10_000
  }
  let curved = utils.reward_for(amount, rate, boosts, duration)
  flat <= curved && curved <= amount * rate * duration * top / (
    types.scale * 10_000
  )
}

// A curve that falls, starts below 1x, or has steps out of order is refused.
fn bad_curve_parts() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    fuzz.int_between(1, 100 * day),
    fuzz.int_between(1, 100 * day),
    fuzz.int_between(1, 20_000),
  )
}

test prop_falling_curve_refused(input via bad_curve_parts()) {
  let (first, gap, drop) = input
  let falling = [Boost(first, 30_000), Boost(first + gap, 30_000 - drop)]
  let below = [Boost(first, 10_000 - drop / 2 - 1)]
  let unordered = [Boost(first + gap, 15_000), Boost(first, 20_000)]
  !utils.valid_boosts(falling) && !utils.valid_boosts(below) && !utils.valid_boosts(
    unordered,
  )
}

// The honest Exit the off-chain code builds is accepted at any moment,
// for any position.
test prop_honest_exit_always_accepted(input via position_and_time()) {
  let (d, at) = input
  spend(d, exit_tx(d, at, exit_outputs(d, at)))
}

// T3: shorting the sponsor's refund by a single unit is always refused.
test prop_short_refund_always_refused(input via position_and_time()) {
  let (d, at) = input
  let refund = d.max_reward - utils.earned(d, at)
  expect [lp_back, lock, fee, _] = exit_outputs(d, at)
  let short = [lp_back, lock, fee, tagged_output(sponsor, refund - 1)]
  refund == 0 || !spend(d, exit_tx(d, at, short))
}

// T3: shorting the member's vested reward by a single unit is always refused.
test prop_short_member_always_refused(input via position_and_time()) {
  let (d, at) = input
  let earned = utils.earned(d, at)
  let net = earned - earned * fee_bps / 10_000
  expect [lp_back, _, fee, refund] = exit_outputs(d, at)
  let short = [lp_back, fixtures.vesting_output(d, at, net - 1), fee, refund]
  net == 0 || !spend(d, exit_tx(d, at, short))
}
