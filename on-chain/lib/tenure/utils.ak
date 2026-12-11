//// Helpers shared by Tenure's validators. See spec/tenure.md.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{blake2b_256}
use aiken/interval.{Finite}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Input, OutputReference, Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use tenure/types.{CampaignSettings, CampaignTerms, PositionDatum, scale}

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

/// Reward for `amount` LP base units at `rate` over `duration` ms.
pub fn reward_for(amount: Int, rate: Int, duration: Int) -> Int {
  amount * rate * duration / scale
}

/// What a position has earned at `now`: nothing before the cliff, then the
/// time stayed, counted up to `end`.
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
      reward_for(datum.amount, datum.rate, stop - datum.since)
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

/// A position token's name: the hash of an output reference spent at join.
pub fn position_name(seed: OutputReference) -> ByteArray {
  blake2b_256(cbor.serialise(seed))
}

/// How many inputs sit at `credential`.
pub fn inputs_at(inputs: List<Input>, credential: Credential) -> Int {
  list.count(
    inputs,
    fn(input) { input.output.address.payment_credential == credential },
  )
}
