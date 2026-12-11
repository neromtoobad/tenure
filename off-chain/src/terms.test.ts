import { customNetwork, MeshWallet, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { FEE_BPS, hasBundledBlueprint, positionName, TenureContract, VESTING_HASH } from "./contract.js";
import { demoTerms } from "./demo.js";
import { decodeSettings } from "./settings.js";
import {
  campaignSettingsData,
  DAY_MS,
  earned,
  exitSplit,
  outRefData,
  type PositionDatum,
  positionFromCbor,
  positionToData,
  rewardFor,
} from "./terms.js";

// Values mirror on-chain/lib/tenure/fixtures.ak, so both sides agree on the
// arithmetic and the encodings.
const t0 = 1_800_000_000_000;
const joinUpper = t0 + 60_000;
const amount = 1_000_000_000n;
const key = (b: string) => b.repeat(28);

function position(since = joinUpper): PositionDatum {
  const end = t0 + 30 * DAY_MS;
  return {
    owner: key("0a"),
    sponsor: key("5b"),
    poolPolicy: key("1b"),
    poolName: "4c505f41",
    amount,
    rewardPolicy: key("2e"),
    rewardName: "524557415244",
    rate: 1_000_000n,
    since,
    end,
    cliff: DAY_MS,
    vestDuration: 30 * DAY_MS,
    recoveryGrace: 7 * DAY_MS,
    maxReward: rewardFor(amount, 1_000_000n, end - since),
  };
}

describe("reward arithmetic (same as on-chain utils.ak)", () => {
  it("reserves 30 days less 60 s of reward", () => {
    expect(position().maxReward).toBe(29_999_305_555n);
  });

  it("pays half-way with a 2% fee and refunds the rest", () => {
    const d = position();
    const s = exitSplit(d, joinUpper + 15 * DAY_MS, FEE_BPS);
    expect(s.earned).toBe(15_000_000_000n);
    expect(s.fee).toBe(300_000_000n);
    expect(s.net + s.fee).toBe(s.earned);
    expect(s.refund + s.earned).toBe(d.maxReward);
  });

  it("pays nothing before the cliff and caps at the end", () => {
    const d = position();
    expect(earned(d, joinUpper + DAY_MS - 1)).toBe(0n);
    expect(earned(d, d.end + 10 * DAY_MS)).toBe(d.maxReward);
  });
});

describe("encodings", () => {
  it("names a position like Aiken's blake2b_256(cbor.serialise(seed))", () => {
    expect(positionName("00".repeat(32), 0)).toBe(
      "a2e5e227858e84f1a8f9b0c1246e6cbc9336d707d43ba43d0e1cb7c51c45f4c9",
    );
    expect(positionName("ab".repeat(32), 300)).toBe(
      "98c4a4b5684c97aa8739d71fd193f330ad94f68c8690d72eb523eeba2f890fc0",
    );
  });

  it("round-trips a position datum", () => {
    const d = position();
    expect(positionFromCbor(serializeData(positionToData(d)))).toEqual(d);
  });

  it("round-trips campaign terms through the Settings datum", () => {
    const terms = demoTerms(key("5b"), key("2e"), t0);
    const pending = { ...terms, pools: [{ ...terms.pools[0]!, rate: 5n }] };
    // SettingsDatum { current, next: Some(pending), next_apply: Some(t0 + 1) }
    const cbor = serializeData({
      alternative: 0,
      fields: [
        campaignSettingsData(terms),
        { alternative: 0, fields: [campaignSettingsData(pending)] },
        { alternative: 0, fields: [t0 + 1] },
      ],
    });
    const { state } = decodeSettings(cbor);
    expect(state.terms).toEqual(terms);
    expect(state.pending).toEqual({ terms: pending, applyAfter: t0 + 1 });
  });

  it("tags fee and refund outputs with the spent position's reference", () => {
    expect(serializeData(outRefData("00".repeat(32), 1))).toBe(`d8799f5820${"00".repeat(32)}01ff`);
  });
});

describe("scripts", () => {
  it("binds exits to the library's linear vesting validator", () => {
    expect(VESTING_HASH).toBe("22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1");
  });

  (hasBundledBlueprint() ? it : it.skip)("derives distinct, deterministic addresses per campaign", () => {
    const network = customNetwork({ name: "devnet", systemStart: 0, slotLengthMs: 1000, epochLength: 432000 });
    const provider = {} as never;
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    const settings = (policyId: string) => ({ policyId, tokenName: "", address: "" });
    const a = new TenureContract({ provider, network, wallet, settings: settings(key("11")), feeKey: key("fe") });
    const a2 = new TenureContract({ provider, network, wallet, settings: settings(key("11")), feeKey: key("fe") });
    const b = new TenureContract({ provider, network, wallet, settings: settings(key("12")), feeKey: key("fe") });
    expect(a.potAddress).toBe(a2.potAddress);
    expect(a.positionPolicy).not.toBe(b.positionPolicy);
    expect(a.potAddress).not.toBe(b.potAddress);
    expect(a.positionAddress.startsWith("addr_test1w")).toBe(true);
  });
});
