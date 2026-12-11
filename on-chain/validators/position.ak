//// The position: a member's locked LP tokens plus the reward reserved for
//// them at join. Mint `Join` opens one, spend `Exit` closes it and pays for
//// the time stayed into ContractsLibrary Linear Vesting. See spec/tenure.md.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, quantity_of, tokens}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use tenure/types.{Burn, Join, PositionDatum, PositionMint, PositionSpend}
use tenure/utils

validator position(
  settings_policy: PolicyId,
  settings_name: AssetName,
  vesting_hash: ScriptHash,
  fee_key: VerificationKeyHash,
  fee_bps: Int,
) {
  mint(redeemer: PositionMint, policy_id: PolicyId, tx: Transaction) {
    when redeemer is {
      Join { seed } -> join(tx, policy_id, seed, settings_policy, settings_name)
      Burn ->
        dict.foldl(
          tokens(tx.mint, policy_id),
          True,
          fn(_name, quantity, ok) { ok && quantity < 0 },
        )
    }
  }

  spend(
    datum: Option<PositionDatum>,
    _redeemer: PositionSpend,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(position) = datum
    exit(tx, own_ref, position, vesting_hash, fee_key, fee_bps)
  }

  else(_) {
    fail
  }
}

/// Mint `Join`: one new position that copies the current terms, starts no
/// earlier than the transaction's upper bound and holds its full reward.
fn join(
  tx: Transaction,
  policy_id: PolicyId,
  seed: OutputReference,
  settings_policy: PolicyId,
  settings_name: AssetName,
) -> Bool {
  let terms = utils.read_terms(tx, settings_policy, settings_name)
  let ub = utils.upper_bound(tx)
  let name = utils.position_name(seed)
  expect [Pair(minted_name, 1)] = dict.to_pairs(tokens(tx.mint, policy_id))
  expect Some(_) = find_input(tx.inputs, seed)
  expect [out] = list.filter(
    tx.outputs,
    fn(output) { quantity_of(output.value, policy_id, name) > 0 },
  )
  expect InlineDatum(raw) = out.datum
  expect d: PositionDatum = raw
  expect Some(pool) = list.find(
    terms.pools,
    fn(p) { p.policy == d.pool_policy && p.name == d.pool_name },
  )
  let same_asset = d.pool_policy == d.reward_policy && d.pool_name == d.reward_name
  and {
    !terms.paused,
    ub <= terms.join_deadline,
    minted_name == name,
    quantity_of(out.value, policy_id, name) == 1,
    out.address.payment_credential == Script(policy_id),
    out.reference_script == None,
    // The datum copies the terms in force.
    d.sponsor == terms.sponsor,
    d.reward_policy == terms.reward_policy,
    d.reward_name == terms.reward_name,
    d.end == terms.end,
    d.cliff == terms.cliff,
    d.vest_duration == terms.vest_duration,
    d.recovery_grace == terms.recovery_grace,
    d.rate == pool.rate,
    !same_asset,
    d.amount > 0,
    d.amount >= terms.min_amount,
    d.cliff >= 0,
    d.vest_duration > 0,
    d.recovery_grace > 0,
    // No backdating, and time left to earn.
    d.since >= ub,
    d.since < d.end,
    // The full reward is reserved in the position.
    d.max_reward == utils.reward_for(d.amount, d.rate, d.end - d.since),
    d.max_reward > 0,
    quantity_of(out.value, d.pool_policy, d.pool_name) >= d.amount,
    quantity_of(out.value, d.reward_policy, d.reward_name) >= d.max_reward,
    list.has(tx.extra_signatories, d.owner),
  }
}

/// Spend `Exit`: the owner leaves, the token burns, and the position pays the
/// earned reward (less the fee) into library vesting, the fee to Tenure and
/// the rest of the reservation back to the sponsor. Reads no Settings.
fn exit(
  tx: Transaction,
  own_ref: OutputReference,
  d: PositionDatum,
  vesting_hash: ScriptHash,
  fee_key: VerificationKeyHash,
  fee_bps: Int,
) -> Bool {
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect Script(own_hash) = own_input.output.address.payment_credential
  expect [Pair(token, 1)] = dict.to_pairs(
    tokens(own_input.output.value, own_hash),
  )
  let now = utils.lower_bound(tx)
  let earned = utils.earned(d, now)
  let fee = earned * fee_bps / 10_000
  let net = earned - fee
  let refund = d.max_reward - earned
  let tag: Data = own_ref
  let lock: Data = VestingDatum {
    beneficiary: VerificationKey(d.owner),
    locker: VerificationKey(d.sponsor),
    vesting: [VestedAsset(d.reward_policy, d.reward_name, net)],
    start_time: now,
    end_time: now + d.vest_duration,
    recovery_time: now + d.vest_duration + d.recovery_grace,
  }
  let holds = fn(output: Output, amount: Int) {
    quantity_of(output.value, d.reward_policy, d.reward_name) >= amount
  }
  and {
    list.has(tx.extra_signatories, d.owner),
    utils.inputs_at(tx.inputs, Script(own_hash)) == 1,
    quantity_of(tx.mint, own_hash, token) == -1,
    or {
      net == 0,
      list.any(
        tx.outputs,
        fn(o) {
          and {
            o.address.payment_credential == Script(vesting_hash),
            o.datum == InlineDatum(lock),
            holds(o, net),
          }
        },
      ),
    },
    or {
      fee == 0,
      list.any(
        tx.outputs,
        fn(o) {
          and {
            o.address.payment_credential == VerificationKey(fee_key),
            o.datum == InlineDatum(tag),
            holds(o, fee),
          }
        },
      ),
    },
    or {
      refund == 0,
      list.any(
        tx.outputs,
        fn(o) {
          and {
            o.address.payment_credential == VerificationKey(d.sponsor),
            o.datum == InlineDatum(tag),
            holds(o, refund),
          }
        },
      ),
    },
  }
}
