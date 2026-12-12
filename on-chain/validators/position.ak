//// The position: a member's locked LP tokens plus the reward reserved for
//// them at join. Mint `Join` opens one and mints two tokens: a state token
//// that stays inside the position and a seat token for the member. Whoever
//// holds the seat may exit, so a seat can be sold or given away without the
//// liquidity leaving. Spend `Exit` burns both and pays for the time stayed,
//// on the campaign's loyalty curve, into ContractsLibrary Linear Vesting.
//// See spec/tenure.md.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, quantity_of, tokens}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use tenure/types.{Burn, Exit, Join, PositionDatum, PositionMint, PositionSpend}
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
      Burn -> burn(tx, policy_id)
    }
  }

  spend(
    datum: Option<PositionDatum>,
    redeemer: PositionSpend,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(position) = datum
    let Exit { beneficiary } = redeemer
    exit(tx, own_ref, position, beneficiary, vesting_hash, fee_key, fee_bps)
  }

  else(_) {
    fail
  }
}

/// Mint `Join`: one new position that copies the current terms, starts no
/// earlier than the transaction's upper bound and holds its full reward,
/// plus its seat token for the member.
fn join(
  tx: Transaction,
  policy_id: PolicyId,
  seed: OutputReference,
  settings_policy: PolicyId,
  settings_name: AssetName,
) -> Bool {
  let terms = utils.read_terms(tx, settings_policy, settings_name)
  let ub = utils.upper_bound(tx)
  let id = utils.position_id(seed)
  let state = utils.state_name(id)
  let seat = utils.seat_name(id)
  expect [Pair(first, 1),
        Pair(second, 1)] = dict.to_pairs(tokens(tx.mint, policy_id))
  expect Some(_) = find_input(tx.inputs, seed)
  expect [out] = list.filter(
    tx.outputs,
    fn(output) { quantity_of(output.value, policy_id, state) > 0 },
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
    first == state,
    second == seat,
    // The position holds its state token and nothing else of this policy:
    // a seat locked inside could never exit.
    dict.to_pairs(tokens(out.value, policy_id)) == [Pair(state, 1)],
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
    d.boosts == terms.boosts,
    utils.valid_boosts(d.boosts),
    !same_asset,
    d.amount > 0,
    d.amount >= terms.min_amount,
    d.cliff >= 0,
    d.vest_duration > 0,
    d.recovery_grace > 0,
    // No backdating, and time left to earn.
    d.since >= ub,
    d.since < d.end,
    // The full reward, at the top of the curve, is reserved in the position.
    d.max_reward == utils.reward_for(
      d.amount,
      d.rate,
      d.boosts,
      d.end - d.since,
    ),
    d.max_reward > 0,
    quantity_of(out.value, d.pool_policy, d.pool_name) >= d.amount,
    quantity_of(out.value, d.reward_policy, d.reward_name) >= d.max_reward,
  }
}

/// Mint `Burn`: tokens burn only in pairs, so a seat burns only together with
/// its state token, which only `Exit` releases. A seat can never be thrown
/// away and leave its position stuck.
fn burn(tx: Transaction, policy_id: PolicyId) -> Bool {
  let burned = tokens(tx.mint, policy_id)
  let quantity = fn(name) { dict.get(burned, name) }
  // Every burned name's partner must burn exactly once. Each name is also
  // the partner of its partner, so this pins every quantity to -1.
  dict.foldl(
    burned,
    True,
    fn(name, _q, ok) {
      let pair = when utils.id_of_state(name) is {
        Some(id) -> Some(utils.seat_name(id))
        None ->
          when utils.id_of_seat(name) is {
            Some(id) -> Some(utils.state_name(id))
            None -> None
          }
      }
      when pair is {
        Some(other) -> ok && quantity(other) == Some(-1)
        None -> False
      }
    },
  )
}

/// Spend `Exit`: the seat holder leaves, both tokens burn, and the position
/// pays the earned reward (less the fee) into library vesting for
/// `beneficiary`, the fee to Tenure and the rest of the reservation back to
/// the sponsor. Reads no Settings.
fn exit(
  tx: Transaction,
  own_ref: OutputReference,
  d: PositionDatum,
  beneficiary: VerificationKeyHash,
  vesting_hash: ScriptHash,
  fee_key: VerificationKeyHash,
  fee_bps: Int,
) -> Bool {
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect Script(own_hash) = own_input.output.address.payment_credential
  expect [Pair(state, 1)] = dict.to_pairs(
    tokens(own_input.output.value, own_hash),
  )
  expect Some(id) = utils.id_of_state(state)
  let now = utils.lower_bound(tx)
  let earned = utils.earned(d, now)
  let fee = earned * fee_bps / 10_000
  let net = earned - fee
  let refund = d.max_reward - earned
  let tag: Data = own_ref
  let lock: Data = VestingDatum {
    beneficiary: VerificationKey(beneficiary),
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
    utils.inputs_at(tx.inputs, Script(own_hash)) == 1,
    // Burning the seat proves the holder spent it.
    quantity_of(tx.mint, own_hash, state) == -1,
    quantity_of(tx.mint, own_hash, utils.seat_name(id)) == -1,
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
