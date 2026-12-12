import type { BuiltTx } from "@meshsdk/core";

import { getBundledValidators, hasBundledBlueprint, quantityOf } from "./contract.js";
import { demoPolicy, demoTerms, DEMO_NAMES, mintDemoTokens } from "./demo.js";
import {
  type CampaignDeployment,
  createTenureFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  type TenureEnv,
  topupOnDevnet,
  waitForBuilt,
  waitUntil,
} from "./node.js";
import { chainTime, launchCampaign, paymentKeyHash } from "./settings.js";
import { type CampaignTerms, earned, unit } from "./terms.js";

// Command line for a Tenure campaign. It submits real transactions to the local
// devnet when one is running (INDEXER_URL in ../.env), else to Demeter. One
// wallet (MNEMONIC) plays every role here: sponsor, member and fee key.
//
//   npm start                          status: blueprint, env, campaign, positions
//   npx tsx src/cli.ts tokens          mint demo LP_A, LP_B and REWARD tokens
//   npx tsx src/cli.ts launch [budget] [applyDelayMs]
//   npx tsx src/cli.ts fund <amount> [utxos]
//   npx tsx src/cli.ts join <A|B> <amount>
//   npx tsx src/cli.ts exit            exit the oldest position you hold the seat of
//   npx tsx src/cli.ts transfer <addr> send that seat to another address
//   npx tsx src/cli.ts claim           claim from your vesting locks
//   npx tsx src/cli.ts set-rate <A|B> <rate>   propose + apply a new rate
//   npx tsx src/cli.ts pause | unpause         propose + apply
//   npx tsx src/cli.ts withdraw        take the unreserved budget back

const fmt = (n: bigint) => n.toLocaleString("en-US");

function requireEnv(): TenureEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")}. See .env.example.`);
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(`No campaign (${DEPLOYMENT_FILE} missing). Launch one first: npx tsx src/cli.ts launch`);
  }
  const c = await createTenureFromEnv({ env, deployment });
  const address = await c.wallet.getChangeAddress();
  return { ...c, deployment, address, key: paymentKeyHash(address) };
}

async function send(
  built: BuiltTx,
  provider: Parameters<typeof waitForBuilt>[0],
  _address: string,
  label: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForBuilt(provider, built);
  console.log(`${label}\n  tx: ${built.txHash}`);
  return built.txHash;
}

async function status(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
    return;
  }
  const { position, pot } = getBundledValidators();
  console.log(`Blueprint: position ${position.length / 2} bytes, pot ${pot.length / 2} bytes`);
  const env = loadEnv();
  if (!env.ok) {
    console.log(`To submit transactions, set: ${env.missing.join(", ")}`);
    return;
  }
  const deployment = loadDeployment();
  if (!deployment) {
    console.log("No campaign yet: npx tsx src/cli.ts tokens && npx tsx src/cli.ts launch");
    return;
  }
  const { contract, settings, provider } = await createTenureFromEnv({ env: env.env, deployment });
  const { terms, pending } = await settings.read();
  const now = await chainTime(provider);
  const rewardUnit = unit(terms.rewardPolicy, terms.rewardName);
  console.log(`Campaign ${settings.ref.policyId}`);
  console.log(`  paused: ${terms.paused}, joins close ${new Date(terms.joinDeadline).toISOString()}, ends ${new Date(terms.end).toISOString()}`);
  for (const p of terms.pools) console.log(`  pool ${p.policy.slice(0, 8)}…${Buffer.from(p.name, "hex")}: rate ${p.rate}`);
  if (pending) console.log(`  pending change, applies after ${new Date(pending.applyAfter).toISOString()}`);
  const pots = await contract.pots();
  console.log(`Pot: ${fmt(pots.reduce((s, u) => s + quantityOf(u, rewardUnit), 0n))} reward units in ${pots.length} UTxO(s) at ${contract.potAddress}`);
  for (const { utxo, datum } of await contract.positions()) {
    console.log(
      `  position ${utxo.input.txHash}#${utxo.input.outputIndex}: ${fmt(datum.amount)} LP, ` +
        `earned ${fmt(earned(datum, now))} of ${fmt(datum.maxReward)}`,
    );
  }
}

async function tokens(): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) console.log("Funded the wallet from the devnet faucet.");
  const { built, policyId } = await mintDemoTokens({
    provider,
    network: await resolveNetwork(env, provider),
    wallet,
    lp: 100_000_000_000n,
    reward: 10_000_000_000_000n,
  });
  await send(built, provider, address, `Minted LP_A, LP_B and REWARD under ${policyId}.`);
}

async function launch(budget: bigint, applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const address = await wallet.getChangeAddress();
  const key = paymentKeyHash(address);
  const terms = demoTerms(key, demoPolicy().policyId, await chainTime(provider));
  const { built, deployment } = await launchCampaign({ provider, wallet, network, terms, applyDelay });
  await send(built, provider, address, "Campaign launched.");
  const full: CampaignDeployment = { ...deployment, feeKey: key, sponsorAddress: address };
  saveDeployment(full);
  console.log(`  saved to ${DEPLOYMENT_FILE}`);
  if (budget > 0n) await fund(budget, 2);
}

async function fund(amount: bigint, count: number): Promise<void> {
  const { contract, settings, provider, address } = await connect();
  const { terms } = await settings.read();
  await send(await contract.fund(terms, amount, count), provider, address, `Funded the pot with ${fmt(amount)} reward units.`);
}

function poolFor(terms: CampaignTerms, which: string) {
  const name = which.toUpperCase() === "B" ? DEMO_NAMES.lpB : DEMO_NAMES.lpA;
  const pool = terms.pools.find((p) => p.name === name);
  if (!pool) throw new Error(`Pool ${which} is not in the campaign`);
  return pool;
}

async function join(which: string, amount: bigint): Promise<void> {
  const { contract, settings, provider, address, key } = await connect();
  const { terms } = await settings.read();
  const { built, datum } = await contract.join(terms, poolFor(terms, which), amount);
  await send(built, provider, address, `Joined with ${fmt(amount)} LP; ${fmt(datum.maxReward)} reward reserved.`);
}

async function exit(): Promise<void> {
  const { contract, provider, address } = await connect();
  const mine = await contract.seats();
  const first = mine.sort((a, b) => a.datum.since - b.datum.since)[0];
  if (!first) throw new Error("You hold no seat");
  const { built, split } = await contract.exit(first.utxo);
  await send(
    built,
    provider,
    address,
    `Exited. Earned ${fmt(split.earned)}: ${fmt(split.net)} vesting, ${fmt(split.fee)} fee, ${fmt(split.refund)} back to the sponsor.`,
  );
}

async function transfer(to: string): Promise<void> {
  const { contract, provider, address } = await connect();
  const first = (await contract.seats()).sort((a, b) => a.datum.since - b.datum.since)[0];
  if (!first) throw new Error("You hold no seat");
  await send(await contract.transferSeat(first.utxo, to), provider, address, `Sent the seat to ${to}.`);
}

async function claim(): Promise<void> {
  const { contract, provider, address, key } = await connect();
  const locks = await contract.vestingLocks(key);
  if (locks.length === 0) throw new Error("No vesting locks for your key");
  for (const { utxo } of locks) await send(await contract.claim(utxo), provider, address, "Claimed what has vested.");
}

async function change(edit: (t: CampaignTerms) => CampaignTerms, label: string): Promise<void> {
  const { settings, provider, address } = await connect();
  const { terms } = await settings.read();
  const proposal = await settings.propose(edit(terms));
  await send(proposal.built, provider, address, `Proposed: ${label}.`);
  console.log(`Waiting until ${new Date(proposal.applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, proposal.applyAfter);
  await send(await settings.apply(), provider, address, `Applied: ${label}.`);
}

async function withdraw(): Promise<void> {
  const { contract, settings, provider, address } = await connect();
  const { terms } = await settings.read();
  const pots = await contract.pots();
  if (pots.length === 0) throw new Error("The pot is empty");
  await send(await contract.withdraw(terms, pots), provider, address, `Withdrew ${pots.length} pot UTxO(s).`);
}

const big = (s: string | undefined, name: string): bigint => {
  if (s === undefined || !/^\d+$/.test(s)) throw new Error(`${name} must be a whole number`);
  return BigInt(s);
};

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      return status();
    case "tokens":
      return tokens();
    case "launch":
      return launch(big(args[0] ?? "1000000000000", "budget"), Number(args[1] ?? "0"));
    case "fund":
      return fund(big(args[0], "amount"), Number(args[1] ?? "1"));
    case "join":
      return join(args[0] ?? "A", big(args[1], "amount"));
    case "exit":
      return exit();
    case "transfer":
      if (!args[0]) throw new Error("Give the address to send the seat to");
      return transfer(args[0]);
    case "claim":
      return claim();
    case "set-rate": {
      const rate = big(args[1], "rate");
      return change(
        (t) => {
          const p = poolFor(t, args[0] ?? "A");
          return { ...t, pools: t.pools.map((q) => (q === p || (q.policy === p.policy && q.name === p.name) ? { ...q, rate } : q)) };
        },
        `pool ${args[0]} rate = ${rate}`,
      );
    }
    case "pause":
      return change((t) => ({ ...t, paused: true }), "paused");
    case "unpause":
      return change((t) => ({ ...t, paused: false }), "unpaused");
    case "withdraw":
      return withdraw();
    default:
      throw new Error(`Unknown command "${command}". Use: status | tokens | launch | fund | join | exit | transfer | claim | set-rate | pause | unpause | withdraw`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
