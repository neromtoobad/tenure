//// Helpers shared by Tenure's validators. See spec/tenure.md.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{blake2b_224}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Input, OutputReference, Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use tenure/types.{
  Boost, CampaignSettings, CampaignTerms, PositionDatum, max_boosts, scale,
}

/// The campaign terms from the Settings reference input. Fails if it is
/// missing or holds another shape. The policy and name must be validator
/// parameters.
pub fn read_terms(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_name: AssetName,
) -> CampaignTerms {
  let datum = get_settings_datum(tx, settings_policy, settings_name)
  expect settings: CampaignSettings = datum.current
  settings.terms
}

/// Time stayed, weighted by the loyalty curve, in ms x 10 000: each ms
/// counts 10 000 before the first step and `bps` after each step.
pub fn weighted(boosts: List<Boost>, duration: Int) -> Int {
  let (total, _) = list.foldl(
    boosts,
    (duration * 10_000, 10_000),
    fn(step, acc) {
      let (sum, previous) = acc
      let extra = if duration > step.after {
        ( step.bps - previous ) * ( duration - step.after )
      } else {
        0
      }
      (sum + extra, step.bps)
    },
  )
  total
}

/// A curve the validators accept: at most `max_boosts` steps, each later than
/// the one before, never below 1x and never lowering the multiplier. Rates
/// that never fall make splitting a stay pay no more than staying (T9).
pub fn valid_boosts(boosts: List<Boost>) -> Bool {
  let (ok, _, _) = list.foldl(
    boosts,
    (list.length(boosts) <= max_boosts, 0, 10_000),
    fn(step, acc) {
      let (ok, last_after, last_bps) = acc
      (
        ok && step.after > last_after && step.bps >= last_bps,
        step.after,
        step.bps,
      )
    },
  )
  ok
}

/// Reward for `amount` LP base units at `rate` over `duration` ms on `boosts`.
pub fn reward_for(
  amount: Int,
  rate: Int,
  boosts: List<Boost>,
  duration: Int,
) -> Int {
  amount * rate * weighted(boosts, duration) / ( scale * 10_000 )
}

/// What a position has earned at `now`: nothing before the cliff, then the
/// time stayed on its curve, counted up to `end`.
pub fn earned(datum: PositionDatum, now: Int) -> Int {
  if now - datum.since < datum.cliff {
    0
  } else {
    let stop = if now < datum.end {
      now
    } else {
      datum.end
    }
    if stop > datum.since {
      reward_for(datum.amount, datum.rate, datum.boosts, stop - datum.since)
    } else {
      0
    }
  }
}

/// The finite upper bound of the validity range. Fails without one.
pub fn upper_bound(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.upper_bound.bound_type
  t
}

/// The finite lower bound of the validity range. Fails without one.
pub fn lower_bound(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.lower_bound.bound_type
  t
}

/// A position's id: the hash of an output reference spent at join (T8).
pub fn position_id(seed: OutputReference) -> ByteArray {
  blake2b_224(cbor.serialise(seed))
}

/// The state token, which stays inside the position.
pub fn state_name(id: ByteArray) -> ByteArray {
  bytearray.push(id, 0)
}

/// The seat token, which goes to the member. Burning it exits the position.
pub fn seat_name(id: ByteArray) -> ByteArray {
  bytearray.push(id, 1)
}

/// The id behind a state token name, if it is one.
pub fn id_of_state(name: ByteArray) -> Option<ByteArray> {
  if bytearray.length(name) == 29 && bytearray.at(name, 0) == 0 {
    Some(bytearray.drop(name, 1))
  } else {
    None
  }
}

/// The id behind a seat token name, if it is one.
pub fn id_of_seat(name: ByteArray) -> Option<ByteArray> {
  if bytearray.length(name) == 29 && bytearray.at(name, 0) == 1 {
    Some(bytearray.drop(name, 1))
  } else {
    None
  }
}

/// How many inputs sit at `credential`.
pub fn inputs_at(inputs: List<Input>, credential: Credential) -> Int {
  list.count(
    inputs,
    fn(input) { input.output.address.payment_credential == credential },
  )
}
