//// Tenure's on-chain types. See spec/tenure.md.

use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// `rate` is reward base units per 1 000 000 LP base units per day.
pub const scale = 86_400_000_000_000

/// One LP token a campaign accepts, and what it earns.
pub type Pool {
  policy: PolicyId,
  name: AssetName,
  rate: Int,
}

/// The campaign terms the sponsor publishes through Settings.
pub type CampaignTerms {
  sponsor: VerificationKeyHash,
  reward_policy: PolicyId,
  reward_name: AssetName,
  pools: List<Pool>,
  min_amount: Int,
  cliff: Int,
  vest_duration: Int,
  recovery_grace: Int,
  join_deadline: Int,
  end: Int,
  paused: Bool,
}

/// The Settings value. The library's typed Settings validator only accepts
/// `Constr(0, [_])`, so the terms sit in one field.
pub type CampaignSettings {
  terms: CampaignTerms,
}

/// A member's position. Every term that prices it is copied here at join.
pub type PositionDatum {
  owner: VerificationKeyHash,
  sponsor: VerificationKeyHash,
  pool_policy: PolicyId,
  pool_name: AssetName,
  amount: Int,
  reward_policy: PolicyId,
  reward_name: AssetName,
  rate: Int,
  since: Int,
  end: Int,
  cliff: Int,
  vest_duration: Int,
  recovery_grace: Int,
  max_reward: Int,
}

/// Redeemer of the position minting policy.
pub type PositionMint {
  Join { seed: OutputReference }
  Burn
}

/// Redeemer of the position spending validator.
pub type PositionSpend {
  Exit
}

/// Redeemer of the pot.
pub type PotRedeemer {
  PotJoin
  Withdraw
}
