import { deserializeAddress, type IFetcher } from "@meshsdk/core";

import { DAY_MS, earned, positionFromCbor, type CampaignTerms, type PositionDatum, unit } from "./terms.js";

// The sponsor's return on a campaign, read from the chain: what each day of
// liquidity that stayed actually cost, how long members stayed, how far up the
// loyalty curve they got, and how much of the budget came back unspent. No
// database: joins and exits are the transactions at the position address.

/** A position that has left, as its exit transaction shows it. */
export type ExitRecord = { txHash: string; at: number; datum: PositionDatum; refund: bigint };

/** A position still open. */
export type LiveRecord = { datum: PositionDatum };

export type CampaignReport = {
  live: number;
  exited: number;
  /** LP base units x days stayed, all positions, capped at each position's end. */
  lpDays: number;
  /** Reward earned so far: paid on exit plus accrued by open positions. */
  earned: bigint;
  /** Reward the sponsor got back from exits (the part members did not earn). */
  refunded: bigint;
  /** Reward per 1 000 000 LP base units per day stayed, as the rate is written. */
  costPerLpDay: number;
  /** Cost per LP-day over the campaign's flat rate: how much the curve added. */
  effectiveMultiplier: number;
  avgStayMs: number;
  /** For each loyalty step: the share of positions that stayed past it. */
  reached: { after: number; bps: number; share: number }[];
};

const stayed = (d: PositionDatum, until: number) => Math.max(0, Math.min(until, d.end) - d.since);

/** Pure: the report from the exits and open positions at `now`. */
export function campaignReport(terms: CampaignTerms, exits: ExitRecord[], live: LiveRecord[], now: number): CampaignReport {
  const stays = [
    ...exits.map((e) => ({ d: e.datum, ms: stayed(e.datum, e.at), earned: e.datum.maxReward - e.refund })),
    ...live.map((l) => ({ d: l.datum, ms: stayed(l.datum, now), earned: earned(l.datum, now) })),
  ];
  const lpDays = stays.reduce((s, x) => s + (Number(x.d.amount) * x.ms) / DAY_MS, 0);
  const total = stays.reduce((s, x) => s + x.earned, 0n);
  const costPerLpDay = lpDays > 0 ? (Number(total) * 1_000_000) / lpDays : 0;
  // The flat rate those same LP-days would have earned, weighted by pool.
  const flat = stays.reduce((s, x) => s + (Number(x.d.amount) * x.ms * Number(x.d.rate)) / DAY_MS / 1_000_000, 0);
  return {
    live: live.length,
    exited: exits.length,
    lpDays,
    earned: total,
    refunded: exits.reduce((s, e) => s + e.refund, 0n),
    costPerLpDay,
    effectiveMultiplier: flat > 0 ? Number(total) / flat : 1,
    avgStayMs: stays.length ? stays.reduce((s, x) => s + x.ms, 0) / stays.length : 0,
    reached: terms.boosts.map((b) => ({
      ...b,
      share: stays.length ? stays.filter((x) => x.ms > b.after).length / stays.length : 0,
    })),
  };
}

type TxUtxos = {
  inputs: { address: string; amount: { unit: string; quantity: string }[]; inline_datum?: string | null }[];
  outputs: { address: string; amount: { unit: string; quantity: string }[]; inline_datum?: string | null }[];
};

/**
 * The exits of a campaign: every transaction that spent a position. The
 * refund is the reward paid back to the position's sponsor key.
 */
export async function readExits(fetcher: IFetcher, positionAddress: string): Promise<ExitRecord[]> {
  const exits: ExitRecord[] = [];
  for (let page = 1; page <= 10; page++) {
    const txs: { tx_hash: string; block_time: number }[] = await fetcher
      .get(`addresses/${positionAddress}/transactions?order=asc&count=100&page=${page}`)
      .catch(() => []);
    for (const tx of txs ?? []) {
      const utxos: TxUtxos = await fetcher.get(`txs/${tx.tx_hash}/utxos`);
      for (const input of utxos.inputs) {
        if (input.address !== positionAddress || !input.inline_datum) continue;
        let datum: PositionDatum;
        try {
          datum = positionFromCbor(input.inline_datum);
        } catch {
          continue;
        }
        const rewardUnit = unit(datum.rewardPolicy, datum.rewardName);
        // The refund output carries the spent position's reference as its datum;
        // plain change to the same key does not.
        const refund = utxos.outputs
          .filter((o) => o.inline_datum && keyOf(o.address) === datum.sponsor)
          .reduce((s, o) => s + o.amount.filter((a) => a.unit === rewardUnit).reduce((t, a) => t + BigInt(a.quantity), 0n), 0n);
        exits.push({ txHash: tx.tx_hash, at: tx.block_time * 1000, datum, refund });
      }
    }
    if (!txs || txs.length < 100) break;
  }
  return exits;
}

function keyOf(address: string): string | undefined {
  try {
    return deserializeAddress(address).pubKeyHash || undefined;
  } catch {
    return undefined;
  }
}
