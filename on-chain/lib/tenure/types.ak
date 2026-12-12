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

/// A loyalty step: from `after` ms into a position, every second earns
/// `bps` / 10 000 of the pool rate. Before the first step a position earns
/// 1x (10 000). Steps rise in time and never lower the multiplier.
pub type Boost {
  after: Int,
  bps: Int,
}

/// At most this many loyalty steps per campaign, to bound script cost.
pub const max_boosts = 4

/// The campaign terms the sponsor publishes through Settings.
pub type CampaignTerms {
  sponsor: VerificationKeyHash,
  reward_policy: PolicyId,
  reward_name: AssetName,
  pools: List<Pool>,
  min_amount: Int,
  boosts: List<Boost>,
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

/// A position. Every term that prices it is copied here at join. Whoever holds
/// its seat token (see utils.seat_name) may exit it.
pub type PositionDatum {
  sponsor: VerificationKeyHash,
  pool_policy: PolicyId,
  pool_name: AssetName,
  amount: Int,
  reward_policy: PolicyId,
  reward_name: AssetName,
  rate: Int,
  boosts: List<Boost>,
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
  /// Burn the position's state and seat tokens; the earned reward vests to
  /// `beneficiary`, chosen by the seat holder.
  Exit { beneficiary: VerificationKeyHash }
}

/// Redeemer of the pot.
pub type PotRedeemer {
  PotJoin
  Withdraw
}
