//// The pot: the sponsor's reward budget. A join may move out of it at most
//// the new position's reserved reward; only the sponsor withdraws.
//// See spec/tenure.md.

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId, flatten, quantity_of, tokens}
use cardano/transaction.{InlineDatum, OutputReference, Transaction, find_input}
use tenure/types.{PositionDatum, PotJoin, PotRedeemer, Withdraw}
use tenure/utils

validator pot(
  settings_policy: PolicyId,
  settings_name: AssetName,
  position_policy: PolicyId,
) {
  spend(
    _datum: Option<Data>,
    redeemer: PotRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    let own_address = own_input.output.address
    when redeemer is {
      PotJoin -> {
        // A join mints exactly a state token and a seat token. The position
        // policy then checks the one output at its address.
        expect [Pair(_, 1),
              Pair(_, 1)] = dict.to_pairs(tokens(tx.mint, position_policy))
        expect [position_out] = list.filter(
          tx.outputs,
          fn(o) { o.address.payment_credential == Script(position_policy) },
        )
        expect InlineDatum(raw) = position_out.datum
        expect position: PositionDatum = raw
        expect [continuing] = list.filter(
          tx.outputs,
          fn(o) { o.address == own_address },
        )
        let spent = flatten(own_input.output.value)
        and {
          utils.inputs_at(tx.inputs, own_address.payment_credential) == 1,
          continuing.datum == own_input.output.datum,
          continuing.reference_script == None,
          // The pot gives up at most the new position's reserved reward,
          // and only in the reward asset.
          list.all(
            spent,
            fn(asset) {
              let (policy, name, quantity) = asset
              let allowance = if policy == position.reward_policy && name == position.reward_name {
                position.max_reward
              } else {
                0
              }
              quantity_of(continuing.value, policy, name) + allowance >= quantity
            },
          ),
        }
      }
      Withdraw -> {
        let terms = utils.read_terms(tx, settings_policy, settings_name)
        list.has(tx.extra_signatories, terms.sponsor)
      }
    }
  }

  else(_) {
    fail
  }
}
