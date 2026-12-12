//// Pot tests: a join may take at most the new position's reserved reward,
//// and only the sponsor withdraws. See spec/tenure.md.

use cardano/assets.{add, from_asset, from_lovelace}
use cardano/transaction.{InlineDatum, Output, Transaction}
use pot
use tenure/fixtures.{
  join_upper, oref, position_datum, position_output, position_policy,
  position_token, position_value, pot_input, pot_output, reward_name,
  reward_policy, settings_input, settings_name, settings_policy, sponsor,
  stranger, terms,
}
use tenure/types.{PotJoin, PotRedeemer, Withdraw}

const budget = 100_000_000_000

fn run(redeemer: PotRedeemer, tx: Transaction) -> Bool {
  pot.pot.spend(
    settings_policy,
    settings_name,
    position_policy,
    None,
    redeemer,
    oref(5),
    tx,
  )
}

/// A join that moves exactly the position's reservation out of the pot.
fn join_with(continuing: Output) -> Transaction {
  let d = position_datum(join_upper)
  let base = fixtures.join_tx(d, position_output(d, position_value(d)), terms())
  Transaction {
    ..base,
    inputs: [pot_input(oref(5), budget), ..base.inputs],
    outputs: [position_output(d, position_value(d)), continuing],
  }
}

fn reserved() -> Int {
  position_datum(join_upper).max_reward
}

test pot_join_ok() {
  run(PotJoin, join_with(pot_output(budget - reserved())))
}

test pot_join_taking_less_is_ok() {
  run(PotJoin, join_with(pot_output(budget - reserved() + 1)))
}

test pot_join_fails_taking_more() fail {
  run(PotJoin, join_with(pot_output(budget - reserved() - 1)))
}

test pot_join_fails_taking_ada() fail {
  // The pot gives up only the reward asset.
  let continuing = pot_output(budget - reserved())
  let continuing = Output {
    ..continuing,
    value: assets.add(continuing.value, "", "", -1_000_000),
  }
  run(PotJoin, join_with(continuing))
}

test pot_join_fails_changing_datum() fail {
  let changed: Data = 42
  run(
    PotJoin,
    join_with(
      Output { ..pot_output(budget - reserved()), datum: InlineDatum(changed) },
    ),
  )
}

test pot_join_fails_without_continuation() fail {
  let d = position_datum(join_upper)
  let tx = join_with(pot_output(budget - reserved()))
  run(
    PotJoin,
    Transaction { ..tx, outputs: [position_output(d, position_value(d))] },
  )
}

test pot_join_fails_two_pots_one_continuation() fail {
  // Double satisfaction: a second pot would be drained by the same output.
  let tx = join_with(pot_output(budget - reserved()))
  run(
    PotJoin,
    Transaction { ..tx, inputs: [pot_input(oref(6), budget), ..tx.inputs] },
  )
}

test pot_join_fails_without_position_mint() fail {
  let tx = join_with(pot_output(budget - reserved()))
  run(PotJoin, Transaction { ..tx, mint: assets.zero })
}

test pot_join_fails_two_positions() fail {
  let tx = join_with(pot_output(budget - reserved()))
  run(
    PotJoin,
    Transaction {
      ..tx,
      mint: from_asset(position_policy, position_token(), 1)
        |> add(position_policy, fixtures.seat_token(), 1)
        |> add(position_policy, "other", 1),
    },
  )
}

fn withdraw_tx(signer: ByteArray) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [pot_input(oref(5), budget)],
    reference_inputs: [settings_input(terms())],
    outputs: [
      Output {
        ..pot_output(0),
        value: from_lovelace(2_000_000)
          |> add(reward_policy, reward_name, budget),
      },
    ],
    extra_signatories: [signer],
  }
}

test pot_withdraw_by_sponsor() {
  run(Withdraw, withdraw_tx(sponsor))
}

test pot_withdraw_fails_by_stranger() fail {
  run(Withdraw, withdraw_tx(stranger))
}

test pot_withdraw_fails_without_settings() fail {
  run(Withdraw, Transaction { ..withdraw_tx(sponsor), reference_inputs: [] })
}

// ------------------------------------------- found by mutation testing

test pot_join_fails_continuing_with_reference_script() fail {
  run(
    PotJoin,
    join_with(
      Output {
        ..pot_output(budget - reserved()),
        reference_script: Some(position_policy),
      },
    ),
  )
}
