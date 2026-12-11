import type { BuiltTx, UTxO } from "@meshsdk/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type CampaignState,
  chainTime,
  DEMO_NAMES,
  demoPolicy,
  demoTerms,
  earned,
  exitSplit,
  FEE_BPS,
  launchCampaign,
  mintDemoTokens,
  type Pool,
  type PositionDatum,
  quantityOf,
  unit,
} from "tenure-off-chain";

import {
  campaignFor,
  type Chain,
  type ConnectedWallet,
  connectChain,
  connectCip30,
  connectDevnetWallet,
  type Deployment,
  devnetTopup,
  explorerAddress,
  explorerTx,
  installedWallets,
  waitForBuilt,
} from "./chain";
import { dateTime, duration, hexToText, parseWhole, short, units } from "./format";

// Tenure's operator key: the fee share of every exit is paid to it. Campaigns
// launched from this app name it; the CLI can name another.
const TENURE_FEE_KEY = "9dcc7a6dee4c19e385251b78e092ed6a74a4446835a14ebf72905810";

type Vesting = { utxo: UTxO; total: bigint; held: bigint; start: number; end: number };

type Snapshot = {
  state: CampaignState;
  pot: bigint;
  /** The largest single pot UTxO: a join reserves from one. */
  potMax: bigint;
  positions: { utxo: UTxO; datum: PositionDatum }[];
  locks: Vesting[];
  chainNow: number;
  readAt: number;
};

type Purse = { balances: Record<string, bigint>; lovelace: bigint };

type Activity = { id: number; label: string; hash?: string; state: "working" | "done" | "failed"; note?: string };

const campaignKey = (chain: Chain) => `tenure.campaign.${chain.config.devnet ? "devnet" : chain.config.network}`;

function storedCampaign(chain: Chain): Deployment | null {
  const raw = localStorage.getItem(campaignKey(chain));
  return raw ? (JSON.parse(raw) as Deployment) : chain.config.campaign;
}

export function App() {
  const [chain, setChain] = useState<Chain | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [purse, setPurse] = useState<Purse>({ balances: {}, lovelace: 0n });
  const [readError, setReadError] = useState<string | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(Date.now());

  useEffect(() => {
    connectChain()
      .then((c) => {
        setChain(c);
        setDeployment(storedCampaign(c));
      })
      .catch((e) => setChainError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // A read-only wallet stand-in lets the page show a campaign before anyone connects.
  const readerWallet = useMemo(
    () => ({ getChangeAddress: async () => wallet?.address ?? "", getUtxos: async () => [] }),
    [wallet],
  );
  const bound = useMemo(
    () => (chain && deployment ? campaignFor(chain, deployment, wallet?.api ?? readerWallet) : null),
    [chain, deployment, wallet, readerWallet],
  );

  const refresh = useCallback(async () => {
    if (!chain) return;
    if (wallet) {
      const mine = await chain.provider.fetchAddressUTxOs(wallet.address).catch(() => [] as UTxO[]);
      const next: Purse = { balances: {}, lovelace: 0n };
      for (const u of mine)
        for (const a of u.output.amount) {
          if (a.unit === "lovelace") next.lovelace += BigInt(a.quantity);
          else next.balances[a.unit] = (next.balances[a.unit] ?? 0n) + BigInt(a.quantity);
        }
      setPurse(next);
    }
    if (!bound) return;
    try {
      const [state, pots, positions, chainNow] = await Promise.all([
        bound.settings.read(),
        bound.contract.pots(),
        bound.contract.positions(),
        chainTime(chain.provider),
      ]);
      const rewardUnit = unit(state.terms.rewardPolicy, state.terms.rewardName);
      let locks: Vesting[] = [];
      if (wallet) {
        locks = (await bound.contract.vestingLocks(wallet.keyHash)).map(({ utxo, datum }) => {
          const v = datum.vesting[0];
          return {
            utxo,
            total: v?.total ?? 0n,
            held: v ? quantityOf(utxo, unit(v.policyId, v.assetName)) : 0n,
            start: datum.startTime,
            end: datum.endTime,
          };
        });
      }
      setSnap({
        state,
        pot: pots.reduce((s, u) => s + quantityOf(u, rewardUnit), 0n),
        potMax: pots.reduce((m, u) => (quantityOf(u, rewardUnit) > m ? quantityOf(u, rewardUnit) : m), 0n),
        positions,
        locks,
        chainNow,
        readAt: Date.now(),
      });
      setReadError(null);
    } catch (e) {
      setReadError(e instanceof Error ? e.message : String(e));
    }
  }, [chain, bound, wallet]);

  useEffect(() => {
    setSnap(null);
    refresh();
    const t = setInterval(refresh, 12_000);
    return () => clearInterval(t);
  }, [refresh]);

  const now = snap ? snap.chainNow + (tick - snap.readAt) : tick;

  const run = useCallback(
    async (label: string, build: () => Promise<BuiltTx>, after?: (b: BuiltTx) => void): Promise<boolean> => {
      if (!chain) return false;
      const id = Date.now();
      const set = (p: Partial<Activity>) => setActivity((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
      setActivity((xs) => [{ id, label, state: "working" as const, note: "Building" }, ...xs].slice(0, 12));
      setBusy(true);
      try {
        const built = await build();
        set({ note: "Waiting for your signature", hash: built.txHash });
        await built.sign({ partial: false });
        set({ note: "Submitting" });
        await built.submit();
        set({ note: "Waiting for a block" });
        await waitForBuilt(chain, built);
        after?.(built);
        set({ state: "done", note: undefined });
        await refresh();
        return true;
      } catch (e) {
        set({ state: "failed", note: e instanceof Error ? e.message : String(e) });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [chain, refresh],
  );

  if (chainError) return <Shell><div className="notice bad">{chainError}</div></Shell>;
  if (!chain) return <Shell><div className="notice">Connecting to the chain…</div></Shell>;

  const terms = snap?.state.terms;
  const isSponsor = Boolean(wallet && terms && wallet.keyHash === terms.sponsor);
  const rewardUnit = terms ? unit(terms.rewardPolicy, terms.rewardName) : "";
  const mine = snap && wallet ? snap.positions.filter((p) => p.datum.owner === wallet.keyHash) : [];
  const reserved = snap ? snap.positions.reduce((s, p) => s + p.datum.maxReward, 0n) : 0n;

  return (
    <Shell chain={chain} wallet={wallet} onWallet={setWallet}>
      <section className="hero">
        <h1>Rewards that grow the longer your liquidity stays.</h1>
        <p className="lede">
          Lock LP tokens in a campaign. After a short cliff you earn by the second, and you can leave whenever you like:
          what you earned vests to you, and the rest of your reserved reward goes back to the sponsor.
        </p>
        {terms && snap && (
          <div className="stats">
            <Stat label="Reward budget left" value={units(snap.pot)} sub={hexToText(terms.rewardName)} />
            <Stat label="Reserved for members" value={units(reserved)} sub={`${snap.positions.length} open position${snap.positions.length === 1 ? "" : "s"}`} />
            <Stat label="Joins close" value={now < terms.joinDeadline ? `in ${duration(terms.joinDeadline - now)}` : "closed"} sub={dateTime(terms.joinDeadline)} />
            <Stat label="Campaign ends" value={now < terms.end ? `in ${duration(terms.end - now)}` : "ended"} sub={dateTime(terms.end)} />
          </div>
        )}
      </section>

      {readError && deployment && <div className="notice bad">Could not read the campaign: {readError}</div>}
      {!deployment && <div className="notice">No campaign on this network yet. Start one below.</div>}

      {terms && snap && (
        <>
          {terms.paused && <div className="notice warn">The sponsor has paused this campaign: new joins are closed. Open positions keep earning and can leave.</div>}
          {snap.state.pending && (
            <div className="notice">
              The sponsor proposed new terms. They can apply from {dateTime(snap.state.pending.applyAfter)}
              {now < snap.state.pending.applyAfter ? ` (in ${duration(snap.state.pending.applyAfter - now)})` : ""}. Positions keep the rate they joined at.
            </div>
          )}
          <Pools
            terms={terms}
            snap={snap}
            purse={purse}
            now={now}
            wallet={wallet}
            busy={busy}
            onJoin={(pool, amount) =>
              bound && wallet && run(`Join ${hexToText(pool.name)} with ${units(amount)} LP`, async () => (await bound.contract.join(terms, pool, amount, wallet.keyHash)).built)
            }
          />
          {wallet && (
            <Positions
              positions={mine}
              now={now}
              rewardName={hexToText(terms.rewardName)}
              busy={busy}
              onLeave={(p) => bound && run(`Leave ${hexToText(p.datum.poolName)} position`, async () => (await bound.contract.exit(p.utxo)).built)}
            />
          )}
          {wallet && snap.locks.length > 0 && (
            <Locks locks={snap.locks} now={now} rewardName={hexToText(terms.rewardName)} busy={busy} onClaim={(l) => bound && run("Claim vested reward", () => bound.contract.claim(l.utxo))} />
          )}
          {isSponsor && bound && (
            <SponsorDesk
              terms={terms}
              state={snap.state}
              pot={snap.pot}
              wallet={wallet!}
              balance={purse.balances[rewardUnit] ?? 0n}
              now={now}
              busy={busy}
              onFund={(amount) => run(`Add ${units(amount)} to the reward budget`, () => bound.contract.fund(terms, amount, 2))}
              onPropose={(next) => run("Propose new terms", async () => (await bound.settings.propose(next)).built)}
              onApply={() => run("Apply the proposed terms", () => bound.settings.apply())}
              onWithdraw={async () => run("Withdraw the unreserved budget", async () => bound.contract.withdraw(terms, await bound.contract.pots()))}
            />
          )}
        </>
      )}

      {wallet && (
        <TestTokens
          chain={chain}
          wallet={wallet}
          purse={purse}
          busy={busy}
          onMint={(lp, reward) =>
            run(lp > 0n ? "Get test LP tokens" : "Get test reward tokens", async () =>
              (await mintDemoTokens({ provider: chain.provider, network: chain.network, wallet: wallet.api, lp, reward })).built,
            )
          }
          onTopup={async () => {
            await devnetTopup(chain, wallet.address, "10000");
            setTimeout(refresh, 3000);
          }}
        />
      )}

      {wallet && (
        <Launch
          busy={busy}
          hasCampaign={Boolean(deployment)}
          onLaunch={async (budget, noticeMs) => {
            const t = demoTerms(wallet.keyHash, demoPolicy().policyId, await chainTime(chain.provider));
            let next: Deployment | null = null;
            await run(
              "Launch a campaign",
              async () => {
                const { built, deployment: d } = await launchCampaign({ provider: chain.provider, wallet: wallet.api, network: chain.network, terms: t, applyDelay: noticeMs });
                next = { ...d, feeKey: TENURE_FEE_KEY, sponsorAddress: wallet.address };
                return built;
              },
              () => {
                if (!next) return;
                localStorage.setItem(campaignKey(chain), JSON.stringify(next));
                setDeployment(next);
              },
            );
            if (next && budget > 0n) {
              const { contract } = campaignFor(chain, next, wallet.api);
              await run(`Add ${units(budget)} to the reward budget`, () => contract.fund(t, budget, 2));
            }
          }}
          onReset={chain.config.campaign && localStorage.getItem(campaignKey(chain)) ? () => {
            localStorage.removeItem(campaignKey(chain));
            setDeployment(chain.config.campaign);
          } : undefined}
        />
      )}

      {activity.length > 0 && <ActivityLog chain={chain} items={activity} />}
      {bound && deployment && <Addresses chain={chain} bound={bound} deployment={deployment} />}
    </Shell>
  );
}

// ------------------------------------------------------------------- layout

function Shell(props: { chain?: Chain; wallet?: ConnectedWallet | null; onWallet?: (w: ConnectedWallet | null) => void; children: React.ReactNode }) {
  const { chain } = props;
  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0b2f8a" /><rect x="7" y="19" width="4" height="6" rx="1" fill="#fff" opacity=".55" /><rect x="14" y="14" width="4" height="11" rx="1" fill="#fff" opacity=".8" /><rect x="21" y="8" width="4" height="17" rx="1" fill="#fff" /></svg>
          <span>Tenure</span>
        </div>
        <div className="top-right">
          {chain && <span className={`net ${chain.config.devnet ? "dev" : ""}`}>{chain.config.devnet ? "Local devnet" : chain.config.network === "preprod" ? "Preprod testnet" : chain.config.network}</span>}
          {chain && props.onWallet && <WalletButton chain={chain} wallet={props.wallet ?? null} onWallet={props.onWallet} />}
        </div>
      </header>
      <main>{props.children}</main>
      <footer className="foot">Tenure runs on Cardano. Test tokens only: nothing here has value.</footer>
    </div>
  );
}

function WalletButton({ chain, wallet, onWallet }: { chain: Chain; wallet: ConnectedWallet | null; onWallet: (w: ConnectedWallet | null) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = open ? installedWallets() : [];
  if (wallet) {
    return (
      <button className="pill ghost" onClick={() => onWallet(null)} title="Disconnect">
        {wallet.icon && <img src={wallet.icon} alt="" width={16} height={16} />}
        {short(wallet.address, 12, 6)}
      </button>
    );
  }
  const pick = async (f: () => Promise<ConnectedWallet>) => {
    setError(null);
    try {
      onWallet(await f());
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="wallet-menu">
      <button className="pill dark" onClick={() => setOpen(!open)}>Connect wallet</button>
      {open && (
        <div className="menu">
          {found.map((w) => (
            <button key={w.id} onClick={() => pick(() => connectCip30(chain, w.id))}>
              <img src={w.icon} alt="" width={20} height={20} /> {w.name}
            </button>
          ))}
          {chain.config.devnet && <button onClick={() => pick(() => connectDevnetWallet(chain))}>Devnet test wallet</button>}
          {found.length === 0 && !chain.config.devnet && <p className="muted">No Cardano wallet found in this browser. Install Lace or Eternl and switch it to {chain.config.network}.</p>}
          {error && <p className="err">{error}</p>}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value num">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

function Card({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

// -------------------------------------------------------------------- pools

function Pools(props: {
  terms: NonNullable<Snapshot["state"]["terms"]>;
  snap: Snapshot;
  purse: Purse;
  now: number;
  wallet: ConnectedWallet | null;
  busy: boolean;
  onJoin: (pool: Pool, amount: bigint) => Promise<boolean> | undefined | null | false;
}) {
  const { terms, snap, now, wallet } = props;
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const closed = terms.paused || now >= terms.joinDeadline;
  const rewardName = hexToText(terms.rewardName);
  return (
    <Card title="Pools" aside={<span className="muted">Cliff {duration(terms.cliff)} · vests over {duration(terms.vestDuration)} · {Number(FEE_BPS) / 100}% fee on what you earn</span>}>
      <table className="table">
        <thead>
          <tr>
            <th>LP token</th>
            <th className="r">Earns per 1,000 LP a day</th>
            <th className="r">LP staying</th>
            <th className="r">Positions</th>
            <th className="r">In your wallet</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {terms.pools.map((p) => {
            const id = p.policy + p.name;
            const inPool = snap.positions.filter((x) => x.datum.poolPolicy === p.policy && x.datum.poolName === p.name);
            const held = props.wallet ? props.purse.balances[unit(p.policy, p.name)] ?? 0n : null;
            const amt = parseWhole(amount);
            const reserve = amt && now < terms.end ? (amt * p.rate * BigInt(terms.end - now)) / 86_400_000_000_000n : 0n;
            return [
              <tr key={id}>
                <td>
                  <span className="token">{hexToText(p.name)}</span>
                  <span className="mono muted"> {short(p.policy, 6, 4)}</span>
                </td>
                <td className="r num">{units((p.rate * 1000n) / 1_000_000n)} {rewardName}</td>
                <td className="r num">{units(inPool.reduce((s, x) => s + x.datum.amount, 0n))}</td>
                <td className="r num">{inPool.length}</td>
                <td className="r num">{held === null ? "—" : units(held)}</td>
                <td className="r">
                  <button className="pill" disabled={!wallet || closed} onClick={() => setOpen(open === id ? null : id)}>
                    {closed ? "Closed" : open === id ? "Cancel" : "Join"}
                  </button>
                </td>
              </tr>,
              open === id && (
                <tr key={`${id}-join`} className="join-row">
                  <td colSpan={6}>
                    <div className="join">
                      <label>
                        LP to lock
                        <div className="input">
                          <input inputMode="numeric" placeholder={`at least ${units(terms.minAmount)}`} value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
                          {held !== null && held > 0n && <button onClick={() => setAmount(held.toString())}>Max</button>}
                        </div>
                      </label>
                      <div className="preview">
                        <div><span>Reserved for you if you stay to the end</span><b className="num">{units(reserve)} {rewardName}</b></div>
                        <div><span>Earning starts after</span><b>{duration(terms.cliff)}</b></div>
                        <div><span>When you leave, your reward vests over</span><b>{duration(terms.vestDuration)}</b></div>
                        {reserve > snap.potMax && <div className="err">The pot can reserve at most {units(snap.potMax)} {rewardName} for one position: lock less, or wait for the sponsor to add budget.</div>}
                      </div>
                      <button
                        className="pill dark"
                        disabled={props.busy || !amt || amt < terms.minAmount || (held !== null && amt > held) || reserve > snap.potMax}
                        onClick={async () => {
                          if (amt && (await props.onJoin(p, amt))) {
                            setOpen(null);
                            setAmount("");
                          }
                        }}
                      >
                        Join with {amt ? units(amt) : "…"} LP
                      </button>
                    </div>
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </Card>
  );
}

// ---------------------------------------------------------------- positions

function TenureBar({ d, now }: { d: PositionDatum; now: number }) {
  const span = d.end - d.since;
  const pct = (t: number) => `${Math.min(100, Math.max(0, ((t - d.since) / span) * 100))}%`;
  const inCliff = now - d.since < d.cliff;
  return (
    <div className="bar" aria-hidden="true">
      <div className="bar-fill" style={{ width: pct(now), background: inCliff ? "#c9d3ea" : undefined }} />
      <div className="bar-cliff" style={{ left: pct(d.since + d.cliff) }} />
    </div>
  );
}

function Positions(props: { positions: Snapshot["positions"]; now: number; rewardName: string; busy: boolean; onLeave: (p: Snapshot["positions"][number]) => void }) {
  const { now } = props;
  return (
    <Card title="Your positions">
      {props.positions.length === 0 && <p className="muted">You have no open position. Join a pool above.</p>}
      <div className="positions">
        {props.positions.map((p) => {
          const d = p.datum;
          const s = exitSplit(d, now, FEE_BPS);
          const inCliff = now - d.since < d.cliff;
          return (
            <div className="position" key={`${p.utxo.input.txHash}#${p.utxo.input.outputIndex}`}>
              <div className="position-top">
                <div>
                  <div className="token">{units(d.amount)} {hexToText(d.poolName)}</div>
                  <div className="muted">Joined {dateTime(d.since)} · {inCliff ? `earning starts in ${duration(d.cliff - (now - d.since))}` : `staying ${duration(now - d.since)}`}</div>
                </div>
                <div className="earned">
                  <div className="stat-label">Earned so far</div>
                  <div className="big num">{units(earned(d, now))}</div>
                  <div className="muted">of {units(d.maxReward)} {props.rewardName} reserved</div>
                </div>
              </div>
              <TenureBar d={d} now={now} />
              <div className="bar-legend muted"><span>Earning from {dateTime(d.since + d.cliff)}</span><span>Campaign ends {dateTime(d.end)}</span></div>
              <div className="split">
                <div><span>If you leave now, vests to you</span><b className="num">{units(s.net)}</b></div>
                <div><span>Fee ({Number(FEE_BPS) / 100}%)</span><b className="num">{units(s.fee)}</b></div>
                <div><span>Back to the sponsor</span><b className="num">{units(s.refund)}</b></div>
                <button className="pill" disabled={props.busy} onClick={() => props.onLeave(p)}>Leave and take {units(d.amount)} LP back</button>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function Locks(props: { locks: Vesting[]; now: number; rewardName: string; busy: boolean; onClaim: (l: Vesting) => void }) {
  return (
    <Card title="Your vesting reward">
      <table className="table">
        <thead>
          <tr><th>Reward</th><th>Vesting</th><th className="r">Claimable now</th><th /></tr>
        </thead>
        <tbody>
          {props.locks.map((l) => {
            const span = Math.max(1, l.end - l.start);
            const t = Math.min(Math.max(props.now - l.start, 0), span);
            const vested = (l.total * BigInt(Math.floor(t))) / BigInt(span);
            const claimable = vested - (l.total - l.held);
            return (
              <tr key={`${l.utxo.input.txHash}#${l.utxo.input.outputIndex}`}>
                <td className="num">{units(l.held)} of {units(l.total)} {props.rewardName} left</td>
                <td>
                  <div className="mini-bar"><div style={{ width: `${(t / span) * 100}%` }} /></div>
                  <span className="muted">{props.now >= l.end ? "fully vested" : `fully vested in ${duration(l.end - props.now)}`}</span>
                </td>
                <td className="r num">{units(claimable > 0n ? claimable : 0n)}</td>
                <td className="r"><button className="pill" disabled={props.busy || claimable <= 0n} onClick={() => props.onClaim(l)}>Claim</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

// ------------------------------------------------------------------ sponsor

function SponsorDesk(props: {
  terms: Snapshot["state"]["terms"];
  state: CampaignState;
  pot: bigint;
  wallet: ConnectedWallet;
  balance: bigint;
  now: number;
  busy: boolean;
  onFund: (amount: bigint) => void;
  onPropose: (t: Snapshot["state"]["terms"]) => void;
  onApply: () => void;
  onWithdraw: () => void;
}) {
  const { terms, state, now } = props;
  const [fund, setFund] = useState("");
  const [rates, setRates] = useState<string[]>(terms.pools.map((p) => p.rate.toString()));
  const [paused, setPaused] = useState(terms.paused);
  useEffect(() => {
    setRates(terms.pools.map((p) => p.rate.toString()));
    setPaused(terms.paused);
  }, [terms]);
  const next = { ...terms, paused, pools: terms.pools.map((p, i) => ({ ...p, rate: parseWhole(rates[i] ?? "") ?? p.rate })) };
  const changed = next.paused !== terms.paused || next.pools.some((p, i) => p.rate !== terms.pools[i].rate);
  const amt = parseWhole(fund);
  const rewardName = hexToText(terms.rewardName);
  return (
    <Card title="Your campaign" aside={<span className="muted">You are the sponsor</span>}>
      <div className="desk">
        <div className="desk-block">
          <h3>Reward budget</h3>
          <p className="muted">{units(props.pot)} {rewardName} in the pot · {units(props.balance)} in your wallet</p>
          <div className="row">
            <div className="input"><input inputMode="numeric" placeholder="Amount to add" value={fund} onChange={(e) => setFund(e.target.value)} /></div>
            <button className="pill dark" disabled={props.busy || !amt || amt > props.balance} onClick={() => amt && props.onFund(amt)}>Add budget</button>
          </div>
          <button className="link" disabled={props.busy || props.pot === 0n} onClick={props.onWithdraw}>Withdraw what members have not reserved</button>
        </div>
        <div className="desk-block">
          <h3>Terms</h3>
          <p className="muted">Changes go out as a proposal and apply after the notice period, so members see them coming. Open positions keep their rate.</p>
          {terms.pools.map((p, i) => (
            <label className="rate" key={p.policy + p.name}>
              <span>{hexToText(p.name)} rate</span>
              <div className="input"><input inputMode="numeric" value={rates[i] ?? ""} onChange={(e) => setRates(rates.map((r, j) => (j === i ? e.target.value : r)))} /></div>
              <span className="muted">= {units(((parseWhole(rates[i] ?? "") ?? 0n) * 1000n) / 1_000_000n)} per 1,000 LP a day</span>
            </label>
          ))}
          <label className="check"><input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} /> Pause new joins</label>
          <div className="row">
            <button className="pill dark" disabled={props.busy || !changed || Boolean(state.pending)} onClick={() => props.onPropose(next)}>Propose</button>
            {state.pending && (
              <button className="pill" disabled={props.busy || now < state.pending.applyAfter} onClick={props.onApply}>
                {now < state.pending.applyAfter ? `Apply in ${duration(state.pending.applyAfter - now)}` : "Apply the proposal"}
              </button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

function TestTokens(props: { chain: Chain; wallet: ConnectedWallet; purse: Purse; busy: boolean; onMint: (lp: bigint, reward: bigint) => void; onTopup: () => void }) {
  const policy = demoPolicy().policyId;
  const bal = (name: string) => props.purse.balances[unit(policy, name)] ?? 0n;
  return (
    <Card title="Test tokens" aside={<span className="muted">{units(props.purse.lovelace / 1_000_000n)} test ADA in your wallet</span>}>
      <p className="muted">
        The demo campaign pays in REWARD for locking LP_A or LP_B. They are free test tokens under an open policy, so you can try every step.
        {!props.chain.config.devnet && " You need some test ADA first: the Cardano testnet faucet sends it."}
      </p>
      <div className="row">
        <span className="chip num">LP_A {units(bal(DEMO_NAMES.lpA))}</span>
        <span className="chip num">LP_B {units(bal(DEMO_NAMES.lpB))}</span>
        <span className="chip num">REWARD {units(bal(DEMO_NAMES.reward))}</span>
        {props.chain.config.devnet && props.chain.config.faucet && <button className="pill" onClick={props.onTopup}>Get 10,000 devnet ADA</button>}
        <button className="pill" disabled={props.busy} onClick={() => props.onMint(100_000_000n, 0n)}>Get 100M of each LP</button>
        <button className="pill" disabled={props.busy} onClick={() => props.onMint(0n, 10_000_000_000n)}>Get 10B REWARD</button>
      </div>
    </Card>
  );
}

function Launch(props: { busy: boolean; hasCampaign: boolean; onLaunch: (budget: bigint, noticeMs: number) => void; onReset?: () => void }) {
  const [open, setOpen] = useState(!props.hasCampaign);
  const [budget, setBudget] = useState("5000000000");
  const [notice, setNotice] = useState("2");
  const b = parseWhole(budget);
  return (
    <Card title="Start a campaign" aside={!open && <button className="link" onClick={() => setOpen(true)}>Start your own</button>}>
      {open ? (
        <>
          <p className="muted">
            Launches a demo campaign with you as sponsor: LP_A earns 1 REWARD per LP a day, LP_B earns 2; a 1-minute cliff, 10-minute vesting,
            joins open 7 days, ends in 14. You need REWARD tokens for the budget.
          </p>
          <div className="row">
            <label className="inline">Budget <div className="input"><input inputMode="numeric" value={budget} onChange={(e) => setBudget(e.target.value)} /></div></label>
            <label className="inline">Notice before changes apply (minutes) <div className="input small"><input inputMode="numeric" value={notice} onChange={(e) => setNotice(e.target.value)} /></div></label>
            <button className="pill dark" disabled={props.busy || b === null} onClick={() => b !== null && props.onLaunch(b, Number(notice || "0") * 60_000)}>Launch</button>
          </div>
        </>
      ) : (
        <p className="muted">Anyone can sponsor a campaign. Yours will show here in place of the current one.</p>
      )}
      {props.onReset && <button className="link" onClick={props.onReset}>Go back to the default campaign</button>}
    </Card>
  );
}

function ActivityLog({ chain, items }: { chain: Chain; items: Activity[] }) {
  return (
    <Card title="Activity">
      <ul className="activity">
        {items.map((a) => {
          const href = a.hash ? explorerTx(chain, a.hash) : null;
          return (
            <li key={a.id} className={a.state}>
              <span className="dot" />
              <span>{a.label}</span>
              <span className="muted">{a.state === "working" ? a.note : a.state === "failed" ? a.note : "confirmed"}</span>
              {a.hash && (href ? <a className="mono" href={href} target="_blank" rel="noreferrer">{short(a.hash)}</a> : <span className="mono muted">{short(a.hash)}</span>)}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Addresses({ chain, bound, deployment }: { chain: Chain; bound: ReturnType<typeof campaignFor>; deployment: Deployment }) {
  const rows: [string, string, boolean][] = [
    ["Campaign Settings (policy)", bound.settings.ref.policyId, false],
    ["Campaign Settings (address)", bound.settings.ref.address, true],
    ["Position tokens (policy)", bound.contract.positionPolicy, false],
    ["Positions (address)", bound.contract.positionAddress, true],
    ["Reward pot (address)", bound.contract.potAddress, true],
    ["Vesting locks (address)", bound.contract.vestingAddress, true],
    ["Fee key", deployment.feeKey, false],
  ];
  return (
    <Card title="On-chain">
      <table className="table addresses">
        <tbody>
          {rows.map(([label, value, isAddr]) => {
            const href = isAddr ? explorerAddress(chain, value) : null;
            return (
              <tr key={label}>
                <td className="muted">{label}</td>
                <td className="mono">{href ? <a href={href} target="_blank" rel="noreferrer">{value}</a> : value}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
