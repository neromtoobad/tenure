import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  output,
  pubKeyAddress,
  serializeAddressObj,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint, quantityOf, TenureContract } from "./contract.js";
import { DEMO_NAMES, demoTerms, mintDemoTokens } from "./demo.js";
import { resolveNetwork, waitForBuilt, waitUntil } from "./node.js";
import { CampaignSettings, chainTime, launchCampaign, paymentKeyHash } from "./settings.js";
import { unit } from "./terms.js";

// End-to-end run of a Tenure campaign on a local Yaci devnet: a sponsor
// launches a campaign with a loyalty curve and funds the pot, a member joins
// with LP tokens and gets the seat, an outsider cannot exit without it, the
// member sells the seat to a buyer (and then cannot exit either), cheating
// exits fail the validator, the buyer exits after the cliff (reward into the
// library's vesting lock for the buyer, fee to the fee key, the rest back to
// the sponsor) and claims what has vested, the sponsor retunes a rate and
// pauses through Settings (new joins then fail) and withdraws the unreserved
// budget.
//
// It runs only when a devnet is up (INDEXER_URL, written to ../.env by
// `just -f devnet/Justfile dev`) and the blueprint is bundled; otherwise it
// skips, so `just test` stays green without a devnet.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Tenure on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no blueprint is bundled. Build the on-chain component first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

(canRun ? describe : describe.skip)("Tenure on a Yaci devnet", () => {
  it("runs a campaign from launch to withdraw", { timeout: 900_000 }, async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    async function newWallet(): Promise<{ wallet: MeshWallet; address: string; key: string }> {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      await provider.addressTopup(address, "10");
      await provider.addressTopup(address, "5000");
      await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 2);
      return { wallet, address, key: paymentKeyHash(address) };
    }

    const send = async (built: BuiltTx, _address: string) => {
      await built.sign();
      await built.submit();
      await waitForBuilt(provider, built);
      return built.txHash;
    };

    const sponsor = await newWallet();
    const member = await newWallet();
    const buyer = await newWallet();
    const feeKey = "fe".repeat(28);
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );

    // Sponsor mints test LP and reward tokens and hands the member some LP.
    const minted = await mintDemoTokens({
      provider,
      network,
      wallet: sponsor.wallet,
      lp: 10_000_000_000n,
      reward: 1_000_000_000_000n,
    });
    await send(minted.built, sponsor.address);
    const lpA = unit(minted.policyId, DEMO_NAMES.lpA);
    const give = await new TxBuilder({ network, provider }).build(
      [
        output({
          address: member.address,
          value: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: lpA, quantity: "5000000000" },
          ],
        }),
      ],
      { payer: sponsor.wallet },
    );
    await send(give, sponsor.address);

    // Launch: short cliff and vesting so the test runs in minutes.
    const terms = {
      ...demoTerms(sponsor.key, minted.policyId, await chainTime(provider)),
      cliff: 10_000,
      vestDuration: 120_000,
      recoveryGrace: 60_000,
    };
    const launch = await launchCampaign({ provider, wallet: sponsor.wallet, network, terms, applyDelay: 0 });
    await send(launch.built, sponsor.address);
    const io = { provider, network, proposeTtlMs: 20_000 };
    const settings = new CampaignSettings({ ...io, wallet: sponsor.wallet, deployment: launch.deployment });
    expect((await settings.read()).terms).toEqual(terms);

    const tenure = (wallet: MeshWallet) =>
      new TenureContract({ provider, network, wallet, settings: settings.ref, feeKey, sponsorAddress: sponsor.address, joinTtlMs: 30_000 });
    const asSponsor = tenure(sponsor.wallet);
    const asMember = tenure(member.wallet);
    const asBuyer = tenure(buyer.wallet);
    const rewardUnit = unit(terms.rewardPolicy, terms.rewardName);
    const potTotal = async () => (await asSponsor.pots()).reduce((s, u) => s + quantityOf(u, rewardUnit), 0n);

    // Fund the pot in two UTxOs.
    await send(await asSponsor.fund(terms, 100_000_000_000n, 2), sponsor.address);
    expect(await potTotal()).toBe(100_000_000_000n);

    // Join: the chain moves the full reward, at the top of the curve, into
    // the position, and the seat goes to the member.
    const pool = terms.pools[0]!;
    const joined = await asMember.join(terms, pool, 1_000_000_000n);
    await send(joined.built, member.address);
    const [position] = await asMember.positions();
    expect(position?.datum).toEqual(joined.datum);
    expect(joined.datum.boosts).toEqual(terms.boosts);
    expect(quantityOf(position!.utxo, rewardUnit)).toBe(joined.datum.maxReward);
    expect(await potTotal()).toBe(100_000_000_000n - joined.datum.maxReward);
    expect((await asMember.seats()).map((p) => p.seat)).toEqual([joined.seat]);

    // Without the seat nobody can exit: an exit that burns only the state
    // token fails the validator.
    await waitUntil(provider, joined.datum.since + terms.cliff + 2_000);
    const refusedWithoutSeat = (as: TenureContract, address: string) =>
      (async () => send((await as.exit(position!.utxo, { withoutSeat: true })).built, address))().then(
        () => "",
        (e: unknown) => String(e),
      );
    const outsider = await refusedWithoutSeat(asSponsor, sponsor.address);
    expect(outsider).toMatch(/script evaluation failed/);
    expect(outsider).toContain(asMember.positionPolicy);

    // The member sells the seat. The liquidity stays; the right to exit moves.
    await send(await asMember.transferSeat(position!.utxo, buyer.address), member.address);
    expect(await asMember.seats()).toHaveLength(0);
    expect((await asBuyer.seats()).map((p) => p.seat)).toEqual([joined.seat]);
    await expect(asMember.exit(position!.utxo)).rejects.toThrow(/does not hold/);
    expect(await refusedWithoutSeat(asMember, member.address)).toMatch(/script evaluation failed/);

    // Cheating exits, built by hand and balanced, fail the validator: the
    // holder keeps the fee, takes one unit of the sponsor's refund, or claims
    // the whole reservation early. The position is untouched afterwards.
    const honest = (await asBuyer.exit(position!.utxo)).split;
    // Each cheat sets all three parts from one split, so it still adds up to
    // the reservation however much is earned between building and sending.
    const cheats = {
      "keeps the fee": { fee: 0n, net: honest.net + honest.fee, refund: honest.refund },
      "shorts the sponsor by one unit": { fee: honest.fee, refund: honest.refund - 1n, net: honest.net + 1n },
      "claims the whole reservation": { fee: honest.fee, refund: 0n, net: honest.net + honest.refund },
    };
    for (const [name, tamper] of Object.entries(cheats)) {
      const attempt = async () => send((await asBuyer.exit(position!.utxo, tamper)).built, buyer.address);
      // Refused by the position validator itself, not by balancing or fees.
      const refused = await attempt().then(() => "", (e: unknown) => String(e));
      expect(refused, `exit that ${name}`).toMatch(/script evaluation failed/);
      expect(refused, `exit that ${name}`).toContain(asMember.positionPolicy);
    }
    expect(await asMember.positions()).toHaveLength(1);

    // The buyer exits: the reward vests to the buyer, fee and refund are paid
    // out, both tokens burn.
    const exited = await asBuyer.exit(position!.utxo);
    await send(exited.built, buyer.address);
    expect(exited.split.earned).toBeGreaterThan(0n);
    expect(await asBuyer.positions()).toHaveLength(0);
    expect(await asBuyer.seats()).toHaveLength(0);
    expect(await asMember.vestingLocks(member.key)).toHaveLength(0);
    const [lock] = await asBuyer.vestingLocks(buyer.key);
    expect(lock?.datum.vesting[0]?.total).toBe(exited.split.net);
    expect(lock?.datum.startTime).toBe(exited.now);
    const feeAddress = serializeAddressObj(pubKeyAddress(feeKey), 0);
    const feeOut = (await provider.fetchAddressUTxOs(feeAddress)).find((u) => quantityOf(u, rewardUnit) === exited.split.fee);
    expect(feeOut).toBeDefined();
    // The refund reaches the sponsor's own wallet address, not a bare key address.
    const refundOut = (await provider.fetchAddressUTxOs(sponsor.address)).find((u) => quantityOf(u, rewardUnit) === exited.split.refund);
    expect(refundOut).toBeDefined();
    expect(quantityOf((await provider.fetchAddressUTxOs(buyer.address, lpA))[0]!, lpA)).toBe(1_000_000_000n);

    // Claim what has vested so far.
    await waitUntil(provider, exited.now + 30_000);
    await send(await asBuyer.claim(lock!.utxo), buyer.address);
    const claimed = (await provider.fetchAddressUTxOs(buyer.address, rewardUnit)).reduce((s, u) => s + quantityOf(u, rewardUnit), 0n);
    expect(claimed).toBeGreaterThan(0n);
    expect(claimed).toBeLessThan(exited.split.net);

    // Retune a rate through Settings, with notice; then pause.
    const retuned = { ...terms, pools: [{ ...pool, rate: 3_000_000n }, ...terms.pools.slice(1)] };
    const propose = await settings.propose(retuned);
    await send(propose.built, sponsor.address);
    expect((await settings.read()).pending?.terms).toEqual(retuned);
    await waitUntil(provider, propose.applyAfter);
    await send(await settings.apply(), sponsor.address);
    expect((await settings.read()).terms.pools[0]!.rate).toBe(3_000_000n);

    const paused = { ...retuned, paused: true };
    const proposePause = await settings.propose(paused);
    await send(proposePause.built, sponsor.address);
    await waitUntil(provider, proposePause.applyAfter);
    await send(await settings.apply(), sponsor.address);
    await expect(asMember.join(paused, paused.pools[0]!, 1_000_000_000n)).rejects.toThrow();

    // The sponsor takes the unreserved budget back.
    await send(await asSponsor.withdraw(paused, await asSponsor.pots()), sponsor.address);
    expect(await potTotal()).toBe(0n);
  });
});
