const nf = new Intl.NumberFormat("en-US");

export const units = (n: bigint | number) => nf.format(n);

export function hexToText(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  const s = bytes.map((b) => String.fromCharCode(parseInt(b, 16))).join("");
  return /^[\x20-\x7e]+$/.test(s) ? s : `${hex.slice(0, 8)}…`;
}

export const short = (s: string, head = 8, tail = 6) => (s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`);

/** "3 d 4 h", "12 min", "45 s" */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 && m < 10 ? ` ${s % 60} s` : ""}`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
  const d = Math.floor(h / 24);
  return `${d} d${h % 24 ? ` ${h % 24} h` : ""}`;
}

export const dateTime = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Parse a whole number typed by a person ("1,000" ok). */
export function parseWhole(s: string): bigint | null {
  const t = s.replace(/[,_\s]/g, "");
  return /^\d+$/.test(t) ? BigInt(t) : null;
}

const cf = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

/** "4.72B", "279.96M" */
export const compact = (n: bigint | number) => cf.format(Number(n));

type Accrual = {
  amount: bigint;
  rate: bigint;
  since: number;
  end: number;
  cliff: number;
  boosts?: { after: number; bps: number }[];
};

/** The curve-weighted stay (in ms, at 1x) for `t` ms: the float twin of weighted(). */
function weightedMs(boosts: Accrual["boosts"], t: number): number {
  let total = t;
  let previous = 1;
  for (const step of boosts ?? []) {
    const m = step.bps / 10_000;
    if (t > step.after) total += (m - previous) * (t - step.after);
    previous = m;
  }
  return total;
}

/** earned() from the off-chain library as a float, for counters that run every frame. */
export function earnedFloat(d: Accrual, now: number): number {
  if (now - d.since < d.cliff) return 0;
  const stop = Math.min(now, d.end);
  return stop > d.since ? (Number(d.amount) * Number(d.rate) * weightedMs(d.boosts, stop - d.since)) / 8.64e13 : 0;
}

/** The multiplier (1 = 1x) a stay of `t` ms earns at. */
export function multiplier(boosts: Accrual["boosts"], t: number): number {
  let m = 1;
  for (const step of boosts ?? []) if (t > step.after) m = step.bps / 10_000;
  return m;
}

/** "1.5×" */
export const times = (m: number) => `${Number(m.toFixed(2))}×`;

/** Reward per second a position is earning at `now` (0 in the cliff or after the end). */
export function perSecond(d: Accrual, now: number): number {
  if (now - d.since < d.cliff || now >= d.end) return 0;
  return ((Number(d.amount) * Number(d.rate)) / 8.64e10) * multiplier(d.boosts, now - d.since);
}
