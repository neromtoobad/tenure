import { type Data, deserializeDatum, mConStr0, mConStr1 } from "@meshsdk/core";

// Tenure's on-chain types as Plutus data, and the reward arithmetic, mirrored
// from on-chain/lib/tenure/{types,utils}.ak. See spec/tenure.md. No Node-only
// dependencies, so a frontend can import it.

/** `rate` is reward base units per 1 000 000 LP base units per day. */
export const SCALE = 86_400_000_000_000n;
export const DAY_MS = 86_400_000;

/** One LP token a campaign accepts, and what it earns. */
export type Pool = { policy: string; name: string; rate: bigint };

/**
 * A loyalty step: from `after` ms into a stay, the rate is multiplied by
 * `bps` / 10 000. Before the first step a position earns 1x.
 */
export type Boost = { after: number; bps: number };

/** At most this many loyalty steps per campaign. */
export const MAX_BOOSTS = 4;

/** The campaign terms held in the Settings UTxO. Times are POSIX ms. */
export type CampaignTerms = {
  sponsor: string;
  rewardPolicy: string;
  rewardName: string;
  pools: Pool[];
  minAmount: bigint;
  boosts: Boost[];
  cliff: number;
  vestDuration: number;
  recoveryGrace: number;
  joinDeadline: number;
  end: number;
  paused: boolean;
};

/** A member's position, as its inline datum holds it. */
export type PositionDatum = {
  sponsor: string;
  poolPolicy: string;
  poolName: string;
  amount: bigint;
  rewardPolicy: string;
  rewardName: string;
  rate: bigint;
  boosts: Boost[];
  since: number;
  end: number;
  cliff: number;
  vestDuration: number;
  recoveryGrace: number;
  maxReward: bigint;
};

/** A stay of `durationMs` weighted by the curve, in ms x 10 000. */
export function weighted(boosts: Boost[], durationMs: number): bigint {
  const t = BigInt(durationMs);
  let total = t * 10_000n;
  let previous = 10_000n;
  for (const step of boosts) {
    if (durationMs > step.after) total += (BigInt(step.bps) - previous) * (t - BigInt(step.after));
    previous = BigInt(step.bps);
  }
  return total;
}

/** The rules the validators apply to a curve. */
export function validBoosts(boosts: Boost[]): boolean {
  let lastAfter = 0;
  let lastBps = 10_000;
  for (const step of boosts) {
    if (!(step.after > lastAfter && step.bps >= lastBps)) return false;
    lastAfter = step.after;
    lastBps = step.bps;
  }
  return boosts.length <= MAX_BOOSTS;
}

/** The multiplier (1 = 1x) a stay of `durationMs` currently earns at. */
export function multiplierAt(boosts: Boost[], durationMs: number): number {
  let bps = 10_000;
  for (const step of boosts) if (durationMs > step.after) bps = step.bps;
  return bps / 10_000;
}

/** Reward for `amount` LP base units at `rate` over `durationMs` on the curve. */
export function rewardFor(amount: bigint, rate: bigint, boosts: Boost[], durationMs: number): bigint {
  return (amount * rate * weighted(boosts, durationMs)) / (SCALE * 10_000n);
}

/** What a position has earned at `now`: nothing before the cliff, then the time stayed up to `end`, on its curve. */
export function earned(d: PositionDatum, now: number): bigint {
  if (now - d.since < d.cliff) return 0n;
  const stop = Math.min(now, d.end);
  return stop > d.since ? rewardFor(d.amount, d.rate, d.boosts, stop - d.since) : 0n;
}

/** How an exit at `now` splits the reserved reward. */
export function exitSplit(d: PositionDatum, now: number, feeBps: bigint) {
  const e = earned(d, now);
  const fee = (e * feeBps) / 10_000n;
  return { earned: e, fee, net: e - fee, refund: d.maxReward - e };
}

const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));

export function termsToData(t: CampaignTerms): Data {
  return mConStr0([
    t.sponsor,
    t.rewardPolicy,
    t.rewardName,
    t.pools.map((p) => mConStr0([p.policy, p.name, p.rate])),
    t.minAmount,
    boostsData(t.boosts),
    t.cliff,
    t.vestDuration,
    t.recoveryGrace,
    t.joinDeadline,
    t.end,
    bool(t.paused),
  ]);
}

/** `CampaignSettings { terms }`: the Settings value (`Constr(0, [_])`). */
export function campaignSettingsData(t: CampaignTerms): Data {
  return mConStr0([termsToData(t)]);
}

const boostsData = (boosts: Boost[]): Data[] => boosts.map((b) => mConStr0([b.after, b.bps]));

export function positionToData(d: PositionDatum): Data {
  return mConStr0([
    d.sponsor,
    d.poolPolicy,
    d.poolName,
    d.amount,
    d.rewardPolicy,
    d.rewardName,
    d.rate,
    boostsData(d.boosts),
    d.since,
    d.end,
    d.cliff,
    d.vestDuration,
    d.recoveryGrace,
    d.maxReward,
  ]);
}

/** An output reference as Plutus data (also the fee/refund tag datum). */
export function outRefData(txHash: string, outputIndex: number): Data {
  return mConStr0([txHash, outputIndex]);
}

// ---- decoding (from Mesh's JSON view of an inline datum) ----

type J = {
  constructor?: number | bigint;
  fields?: J[];
  int?: number | bigint;
  bytes?: string;
  list?: J[];
};

const ctor = (v: J | undefined): number => {
  const c = v?.constructor;
  if (typeof c !== "number" && typeof c !== "bigint") throw new Error("expected a constructor");
  return Number(c);
};
const int = (v: J | undefined): bigint => {
  if (v?.int === undefined) throw new Error("expected an integer");
  return BigInt(v.int);
};
const boostsFrom = (v: J | undefined): Boost[] =>
  (v?.list ?? []).map((b) => ({ after: Number(int(b.fields?.[0])), bps: Number(int(b.fields?.[1])) }));
const bytes = (v: J | undefined): string => {
  if (typeof v?.bytes !== "string") throw new Error("expected bytes");
  return v.bytes;
};

export function termsFromJson(v: J): CampaignTerms {
  if (ctor(v) !== 0) throw new Error("not CampaignTerms");
  const f = v.fields ?? [];
  return {
    sponsor: bytes(f[0]),
    rewardPolicy: bytes(f[1]),
    rewardName: bytes(f[2]),
    pools: (f[3]?.list ?? []).map((p) => ({
      policy: bytes(p.fields?.[0]),
      name: bytes(p.fields?.[1]),
      rate: int(p.fields?.[2]),
    })),
    minAmount: int(f[4]),
    boosts: boostsFrom(f[5]),
    cliff: Number(int(f[6])),
    vestDuration: Number(int(f[7])),
    recoveryGrace: Number(int(f[8])),
    joinDeadline: Number(int(f[9])),
    end: Number(int(f[10])),
    paused: ctor(f[11]) === 1,
  };
}

/** Decode `CampaignSettings { terms }` from its JSON view. */
export function campaignSettingsFromJson(v: J): CampaignTerms {
  if (ctor(v) !== 0) throw new Error("Settings value is not CampaignSettings");
  return termsFromJson(v.fields?.[0] as J);
}

export function positionFromCbor(datumCbor: string): PositionDatum {
  const v = deserializeDatum<J>(datumCbor);
  if (ctor(v) !== 0) throw new Error("not a PositionDatum");
  const f = v.fields ?? [];
  return {
    sponsor: bytes(f[0]),
    poolPolicy: bytes(f[1]),
    poolName: bytes(f[2]),
    amount: int(f[3]),
    rewardPolicy: bytes(f[4]),
    rewardName: bytes(f[5]),
    rate: int(f[6]),
    boosts: boostsFrom(f[7]),
    since: Number(int(f[8])),
    end: Number(int(f[9])),
    cliff: Number(int(f[10])),
    vestDuration: Number(int(f[11])),
    recoveryGrace: Number(int(f[12])),
    maxReward: int(f[13]),
  };
}

/** A Mesh asset unit: "lovelace" or policy id + hex name. */
export function unit(policy: string, name: string): string {
  return policy === "" ? "lovelace" : policy + name;
}
