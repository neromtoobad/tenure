import { customNetwork, MeshWallet, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { FEE_BPS, hasBundledBlueprint, positionId, TenureContract, VESTING_HASH } from "./contract.js";
import { demoTerms } from "./demo.js";
import { campaignReport } from "./report.js";
import { decodeSettings } from "./settings.js";
import {
  campaignSettingsData,
  DAY_MS,
  earned,
  exitSplit,
  multiplierAt,
  outRefData,
  type PositionDatum,
  positionFromCbor,
  positionToData,
  rewardFor,
  validBoosts,
} from "./terms.js";

// Values mirror on-chain/lib/tenure/fixtures.ak, so both sides agree on the
// arithmetic and the encodings.
const t0 = 1_800_000_000_000;
const joinUpper = t0 + 60_000;
const amount = 1_000_000_000n;
const key = (b: string) => b.repeat(28);
/** 1x for ten days, 1.5x from day 10, 2x from day 20 (fixtures.ak terms()). */
const boosts = [
  { after: 10 * DAY_MS, bps: 15_000 },
  { after: 20 * DAY_MS, bps: 20_000 },
];

function position(since = joinUpper): PositionDatum {
  const end = t0 + 30 * DAY_MS;
  return {
    sponsor: key("5b"),
    poolPolicy: key("1b"),
    poolName: "4c505f41",
    amount,
    rewardPolicy: key("2e"),
    rewardName: "524557415244",
    rate: 1_000_000n,
    boosts,
    since,
    end,
    cliff: DAY_MS,
    vestDuration: 30 * DAY_MS,
    recoveryGrace: 7 * DAY_MS,
    maxReward: rewardFor(amount, 1_000_000n, boosts, end - since),
  };
}

describe("reward arithmetic (same as on-chain utils.ak)", () => {
  it("reserves the whole curve: 30 days less 60 s", () => {
    expect(position().maxReward).toBe(44_998_611_111n);
    expect(rewardFor(amount, 1_000_000n, [], 30 * DAY_MS - 60_000)).toBe(29_999_305_555n);
  });

  it("pays more for staying: 10 days 10e9, 20 days 25e9, 25 days 35e9", () => {
    const d = position();
    expect(earned(d, joinUpper + 10 * DAY_MS)).toBe(10_000_000_000n);
    expect(earned(d, joinUpper + 20 * DAY_MS)).toBe(25_000_000_000n);
    expect(earned(d, joinUpper + 25 * DAY_MS)).toBe(35_000_000_000n);
    expect(multiplierAt(boosts, 25 * DAY_MS)).toBe(2);
  });

  it("accepts only rising curves of at most four steps", () => {
    expect(validBoosts(boosts)).toBe(true);
    expect(validBoosts([])).toBe(true);
    expect(validBoosts([{ after: DAY_MS, bps: 20_000 }, { after: 2 * DAY_MS, bps: 15_000 }])).toBe(false);
    expect(validBoosts([{ after: DAY_MS, bps: 9_999 }])).toBe(false);
    expect(validBoosts([{ after: 0, bps: 15_000 }])).toBe(false);
    expect(validBoosts([1, 2, 3, 4, 5].map((n) => ({ after: n * DAY_MS, bps: 10_000 + n })))).toBe(false);
  });

  it("pays half-way with a 2% fee and refunds the rest", () => {
    const d = position();
    const s = exitSplit(d, joinUpper + 15 * DAY_MS, FEE_BPS);
    expect(s.earned).toBe(17_500_000_000n);
    expect(s.fee).toBe(350_000_000n);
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
  it("ids a position like Aiken's blake2b_224(cbor.serialise(seed))", () => {
    expect(positionId("00".repeat(32), 0)).toBe("c8e6190438a19f746cd5f54280afe11004c93806d2b87792201eb680");
    expect(positionId("ab".repeat(32), 300)).toBe("a0c7a793fbab5aabe3d51480dc113745583bedebd0a9bbb976ba0a49");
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

describe("sponsor report", () => {
  const terms = { ...demoTerms(key("5b"), key("2e"), t0), boosts, end: t0 + 30 * DAY_MS };
  it("prices each LP-day and shows how far up the curve members got", () => {
    const d = position();
    // One member left after 5 days (1x), one is still in after 25 days.
    const leftAt = joinUpper + 5 * DAY_MS;
    const exits = [{ txHash: "aa", at: leftAt, datum: d, refund: d.maxReward - earned(d, leftAt) }];
    const live = [{ datum: d }];
    const r = campaignReport(terms, exits, live, joinUpper + 25 * DAY_MS);
    expect(r.exited).toBe(1);
    expect(r.live).toBe(1);
    expect(r.earned).toBe(5_000_000_000n + 35_000_000_000n);
    expect(r.refunded).toBe(d.maxReward - 5_000_000_000n);
    expect(r.lpDays).toBeCloseTo(1_000_000_000 * 30, 0);
    // 40e9 for 30 000 M LP-days: 1.333 per million LP per day, vs a 1.0 rate.
    expect(r.costPerLpDay).toBeCloseTo(40e9 / 30_000, 6);
    expect(r.effectiveMultiplier).toBeCloseTo(4 / 3, 6);
    expect(r.reached.map((x) => x.share)).toEqual([0.5, 0.5]);
  });
});
