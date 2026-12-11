import { type Data, deserializeDatum, mConStr0, mConStr1 } from "@meshsdk/core";

// Tenure's on-chain types as Plutus data, and the reward arithmetic, mirrored
// from on-chain/lib/tenure/{types,utils}.ak. See spec/tenure.md. No Node-only
// dependencies, so a frontend can import it.

/** `rate` is reward base units per 1 000 000 LP base units per day. */
export const SCALE = 86_400_000_000_000n;
export const DAY_MS = 86_400_000;

/** One LP token a campaign accepts, and what it earns. */
export type Pool = { policy: string; name: string; rate: bigint };

/** The campaign terms held in the Settings UTxO. Times are POSIX ms. */
export type CampaignTerms = {
  sponsor: string;
  rewardPolicy: string;
  rewardName: string;
  pools: Pool[];
  minAmount: bigint;
  cliff: number;
  vestDuration: number;
  recoveryGrace: number;
  joinDeadline: number;
  end: number;
  paused: boolean;
};

/** A member's position, as its inline datum holds it. */
export type PositionDatum = {
  owner: string;
  sponsor: string;
  poolPolicy: string;
  poolName: string;
  amount: bigint;
  rewardPolicy: string;
  rewardName: string;
  rate: bigint;
  since: number;
  end: number;
  cliff: number;
  vestDuration: number;
  recoveryGrace: number;
  maxReward: bigint;
};

/** Reward for `amount` LP base units at `rate` over `durationMs`. */
export function rewardFor(amount: bigint, rate: bigint, durationMs: number): bigint {
  return (amount * rate * BigInt(durationMs)) / SCALE;
}

/** What a position has earned at `now`: nothing before the cliff, then the time stayed up to `end`. */
export function earned(d: PositionDatum, now: number): bigint {
  if (now - d.since < d.cliff) return 0n;
  const stop = Math.min(now, d.end);
  return stop > d.since ? rewardFor(d.amount, d.rate, stop - d.since) : 0n;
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

export function positionToData(d: PositionDatum): Data {
  return mConStr0([
    d.owner,
    d.sponsor,
    d.poolPolicy,
    d.poolName,
    d.amount,
    d.rewardPolicy,
    d.rewardName,
    d.rate,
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
    cliff: Number(int(f[5])),
    vestDuration: Number(int(f[6])),
    recoveryGrace: Number(int(f[7])),
    joinDeadline: Number(int(f[8])),
    end: Number(int(f[9])),
    paused: ctor(f[10]) === 1,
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
    owner: bytes(f[0]),
    sponsor: bytes(f[1]),
    poolPolicy: bytes(f[2]),
    poolName: bytes(f[3]),
    amount: int(f[4]),
    rewardPolicy: bytes(f[5]),
    rewardName: bytes(f[6]),
    rate: int(f[7]),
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
