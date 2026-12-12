import type { BuiltTx, UTxO } from "@meshsdk/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CampaignState,
  type CampaignTerms,
  chainTime,
  DEMO_NAMES,
  demoPolicy,
  demoTerms,
  exitSplit,
  FEE_BPS,
  launchCampaign,
  mintDemoTokens,
  type Boost,
  campaignReport,
  type CampaignReport,
  type Pool,
  type PositionDatum,
  quantityOf,
  readExits,
  rewardFor,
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
import { compact, dateTime, duration, earnedFloat, hexToText, multiplier, parseWhole, perSecond, short, times, units } from "./format";

// Tenure's operator key: the fee share of every exit is paid to it. Campaigns
// launched from this app name it; the CLI can name another.
const TENURE_FEE_KEY = "9dcc7a6dee4c19e385251b78e092ed6a74a4446835a14ebf72905810";
const REPO = "https://github.com/neromtoobad/tenure";

type Vesting = { utxo: UTxO; total: bigint; held: bigint; start: number; end: number };
type Held = { utxo: UTxO; datum: PositionDatum };

type Snapshot = {
  state: CampaignState;
  pot: bigint;
  /** The largest single pot UTxO: a join reserves from one. */
  potMax: bigint;
  positions: Held[];
  locks: Vesting[];
  chainNow: number;
  readAt: number;
};

type Purse = { balances: Record<string, bigint>; lovelace: bigint };
type Activity = { id: number; label: string; hash?: string; state: "working" | "done" | "failed"; note?: string; at: number };
type Tab = "earn" | "sponsor" | "proof";

const TABS: [Tab, string][] = [["earn", "Earn"], ["sponsor", "Sponsor"], ["proof", "Proof"]];
const campaignKey = (chain: Chain) => `tenure.campaign.${chain.config.devnet ? "devnet" : chain.config.network}`;
const tabFromHash = (): Tab => (["sponsor", "proof"].includes(location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : "earn");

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
  const [tab, setTabState] = useState<Tab>(tabFromHash);

  const setTab = (t: Tab) => {
    history.replaceState(null, "", t === "earn" ? location.pathname : `#${t}`);
    setTabState(t);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  useEffect(() => {
    connectChain()
      .then((c) => {
        setChain(c);
        setDeployment(storedCampaign(c));
      })
      .catch((e) => setChainError(e instanceof Error ? e.message : String(e)));
    const t = setInterval(() => setTick(Date.now()), 1000);
    const onHash = () => setTabState(tabFromHash());
    addEventListener("hashchange", onHash);
    return () => {
      clearInterval(t);
      removeEventListener("hashchange", onHash);
    };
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
      const msg = e instanceof Error ? e.message : String(e);
      // A devnet restarts empty: a campaign saved in this browser from an earlier run is gone.
      if (chain.config.devnet && /not found/i.test(msg) && localStorage.getItem(campaignKey(chain))) {
        localStorage.removeItem(campaignKey(chain));
        setDeployment(chain.config.campaign);
        return;
      }
      setReadError(msg);
    }
  }, [chain, bound, wallet]);

  useEffect(() => {
    setSnap(null);
    refresh();
    const t = setInterval(refresh, 12_000);
    return () => clearInterval(t);
  }, [refresh]);

  // Chain time, extrapolated from the last read so the counters run smoothly.
  const clock = useRef({ chainNow: 0, readAt: 0 });
  if (snap) clock.current = { chainNow: snap.chainNow, readAt: snap.readAt };
  const chainClock = useCallback(() => (clock.current.readAt ? clock.current.chainNow + (Date.now() - clock.current.readAt) : Date.now()), []);
  const now = snap ? snap.chainNow + (tick - snap.readAt) : tick;

  const run = useCallback(
    async (label: string, build: () => Promise<BuiltTx>, after?: (b: BuiltTx) => void): Promise<boolean> => {
      if (!chain) return false;
      const id = Date.now();
      const set = (p: Partial<Activity>) => setActivity((xs) => xs.map((x) => (x.id === id ? { ...x, ...p, at: Date.now() } : x)));
      setActivity((xs) => [{ id, label, state: "working" as const, note: "Building the transaction", at: Date.now() }, ...xs].slice(0, 20));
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
        set({ state: "failed", note: friendly(e) });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [chain, refresh],
  );

  if (chainError) return <Shell tab={tab} setTab={setTab}><div className="notice bad rise">{chainError}</div></Shell>;
  if (!chain) return <Shell tab={tab} setTab={setTab}><div className="loading"><span className="spinner" />Connecting to the chain</div></Shell>;

  const terms = snap?.state.terms;
  const isSponsor = Boolean(wallet && terms && wallet.keyHash === terms.sponsor);
  const rewardUnit = terms ? unit(terms.rewardPolicy, terms.rewardName) : "";
  const rewardName = terms ? hexToText(terms.rewardName) : "REWARD";
  // Yours are the positions whose seat sits in your wallet: the seat, not the joiner's key, may exit.
  const mine = snap && wallet && bound ? snap.positions.filter((p) => (purse.balances[bound.contract.seatOf(p.utxo)] ?? 0n) > 0n) : [];
  const reserved = snap ? snap.positions.reduce((s, p) => s + p.datum.maxReward, 0n) : 0n;

  const leave = (p: Held) => bound && run(`Leave the ${hexToText(p.datum.poolName)} position`, async () => (await bound.contract.exit(p.utxo)).built);
  const sendSeat = (p: Held, to: string) => bound && run(`Send the ${hexToText(p.datum.poolName)} seat to ${short(to, 12, 6)}`, () => bound.contract.transferSeat(p.utxo, to));

  const notices = terms && snap && (
    <>
      {terms.paused && <div className="notice warn rise">The sponsor has paused this campaign: new joins are closed. Open positions keep earning and can leave.</div>}
      {snap.state.pending && (
        <div className="notice rise">
          The sponsor proposed new terms. They can apply from {dateTime(snap.state.pending.applyAfter)}
          {now < snap.state.pending.applyAfter ? ` (in ${duration(snap.state.pending.applyAfter - now)})` : ""}. Open positions keep the rate they joined at.
        </div>
      )}
    </>
  );

  return (
    <Shell tab={tab} setTab={setTab} chain={chain} wallet={wallet} purse={purse} onWallet={setWallet}>
      {readError && deployment && <div className="notice bad rise">Could not read the campaign: {readError}</div>}

      {tab === "earn" && (
        <>
          <Hero
            terms={terms ?? null}
            snap={snap}
            mine={mine}
            reserved={reserved}
            now={now}
            clock={chainClock}
            wallet={wallet}
            hasCampaign={Boolean(deployment)}
            loading={Boolean(deployment) && !snap && !readError}
            busy={busy}
            onLeave={() => mine[0] && leave(mine[0])}
            onSponsor={() => setTab("sponsor")}
          />
          {terms && snap && (
            <>
              <Stats terms={terms} snap={snap} reserved={reserved} now={now} />
              {notices}
              <Pools
                terms={terms}
                snap={snap}
                purse={purse}
                now={now}
                wallet={wallet}
                busy={busy}
                onJoin={(pool, amount) =>
                  bound && wallet && run(`Join ${hexToText(pool.name)} with ${units(amount)} LP`, async () => (await bound.contract.join(terms, pool, amount)).built)
                }
              />
              {mine.length > 0 && <Positions positions={mine} now={now} clock={chainClock} rewardName={rewardName} busy={busy} onLeave={leave} onSend={sendSeat} />}
              {wallet && snap.locks.length > 0 && (
                <Locks locks={snap.locks} now={now} clock={chainClock} rewardName={rewardName} busy={busy} onClaim={(l) => bound && run("Claim vested reward", () => bound.contract.claim(l.utxo))} />
              )}
            </>
          )}
          {!snap && !deployment && <HowItWorks />}
          {snap && mine.length === 0 && <HowItWorks />}
          {wallet && (
            <TestTokens
              chain={chain}
              purse={purse}
              busy={busy}
              onMint={(lp, reward) =>
                run(lp > 0n ? "Mint test LP tokens" : "Mint test REWARD tokens", async () =>
                  (await mintDemoTokens({ provider: chain.provider, network: chain.network, wallet: wallet.api, lp, reward })).built,
                )
              }
              onTopup={async () => {
                await devnetTopup(chain, wallet.address, "10000");
                setTimeout(refresh, 3000);
              }}
            />
          )}
        </>
      )}

      {tab === "sponsor" && (
        <>
          <PageHead
            eyebrow="Sponsor"
            title="Pay for liquidity that stays."
            lede="Fund a reward budget, pick the LP tokens it pays for and the rate for each. Every member's full reward is reserved the moment they join, so you only ever pay for time their liquidity actually stayed; whatever they don't earn comes back to you."
          />
          {notices}
          {terms && snap && bound && <Results chain={chain} terms={terms} snap={snap} positionAddress={bound.contract.positionAddress} now={now} />}
          {!wallet && <div className="notice rise">Connect a wallet to sponsor a campaign or manage yours.</div>}
          {terms && snap && wallet && !isSponsor && (
            <div className="notice rise">
              The campaign on this page belongs to sponsor key <span className="mono">{short(terms.sponsor, 8, 6)}</span>. Connect that wallet to manage it, or start your own below.
            </div>
          )}
          {isSponsor && bound && terms && snap && (
            <SponsorDesk
              terms={terms}
              state={snap.state}
              pot={snap.pot}
              reserved={reserved}
              balance={purse.balances[rewardUnit] ?? 0n}
              now={now}
              busy={busy}
              onFund={(amount) => run(`Add ${units(amount)} ${rewardName} to the budget`, () => bound.contract.fund(terms, amount, 2))}
              onPropose={(next) => run("Propose new terms", async () => (await bound.settings.propose(next)).built)}
              onApply={() => run("Apply the proposed terms", () => bound.settings.apply())}
              onWithdraw={async () => run("Withdraw the unreserved budget", async () => bound.contract.withdraw(terms, await bound.contract.pots()))}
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
                  await run(`Add ${units(budget)} REWARD to the budget`, () => contract.fund(t, budget, 2));
                }
              }}
              onReset={chain.config.campaign && localStorage.getItem(campaignKey(chain)) ? () => {
                localStorage.removeItem(campaignKey(chain));
                setDeployment(chain.config.campaign);
              } : undefined}
            />
          )}
        </>
      )}

      {tab === "proof" && (
        <>
          <PageHead
            eyebrow="Proof"
            title="Everything here lives on chain."
            lede="Tenure is three Aiken validators and a Settings UTxO from the contracts-library. Positions, the reward pot and vesting locks are ordinary UTxOs at these addresses; this page reads them straight from the chain."
          />
          {bound && deployment ? <Addresses chain={chain} bound={bound} deployment={deployment} /> : <div className="notice rise">No campaign on this network yet.</div>}
          <ActivityLog chain={chain} items={activity} />
        </>
      )}

      <Toasts chain={chain} items={activity} tick={tick} />
    </Shell>
  );
}

/** Wallet and library errors, cut to what a person can act on. */
function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/user (declined|rejected)|declined to sign|refused to sign/i.test(msg)) return "You declined to sign. Nothing was sent.";
  if (/ledger refused/i.test(msg)) return "The ledger refused this transaction, so nothing changed. Wait a few seconds for the chain to catch up and try again.";
  if (/insufficient|not enough|UTxO Balance Insufficient/i.test(msg)) return "Not enough ADA or tokens in your wallet for this.";
  return msg.length > 220 ? `${msg.slice(0, 220)}…` : msg;
}

// ------------------------------------------------------------------- layout

function Logo() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <circle cx="14" cy="14" r="11.5" fill="none" stroke="#26314f" strokeWidth="2.2" />
      <path d="M14 2.5a11.5 11.5 0 0 1 10.9 15.2" fill="none" stroke="url(#lg)" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="14" cy="14" r="3" fill="#eef2fb" />
      <defs><linearGradient id="lg" x1="0" x2="1"><stop offset="0" stopColor="#4f7bff" /><stop offset="1" stopColor="#a9c1ff" /></linearGradient></defs>
    </svg>
  );
}

function Shell(props: {
  tab: Tab;
  setTab: (t: Tab) => void;
  chain?: Chain;
  wallet?: ConnectedWallet | null;
  purse?: Purse;
  onWallet?: (w: ConnectedWallet | null) => void;
  children: React.ReactNode;
}) {
  const { chain } = props;
  return (
    <div className="page">
      <div className="backdrop" aria-hidden="true"><div className="glow" /><div className="grid" /></div>
      <header className="top">
        <a className="brand" href="#" onClick={(e) => { e.preventDefault(); props.setTab("earn"); }}><Logo />Tenure</a>
        <nav className="tabs" aria-label="Sections">
          {TABS.map(([id, label]) => (
            <button key={id} className={props.tab === id ? "on" : ""} onClick={() => props.setTab(id)}>{label}</button>
          ))}
        </nav>
        <div className="top-right">
          {chain && <span className={`net ${chain.config.devnet ? "dev" : ""}`}><i />{chain.config.devnet ? "Local devnet" : chain.config.network === "preprod" ? "Preprod" : chain.config.network}</span>}
          {chain && props.onWallet && <WalletButton chain={chain} wallet={props.wallet ?? null} purse={props.purse} onWallet={props.onWallet} />}
        </div>
      </header>
      <main key={props.tab} className="view">{props.children}</main>
      <footer className="foot">
        <span>Tenure · liquidity rewards that grow the longer you stay. Test tokens only: nothing here has value.</span>
        <a href={REPO} target="_blank" rel="noreferrer">Source on GitHub</a>
      </footer>
    </div>
  );
}

function WalletButton({ chain, wallet, purse, onWallet }: { chain: Chain; wallet: ConnectedWallet | null; purse?: Purse; onWallet: (w: ConnectedWallet | null) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open]);
  const found = open && !wallet ? installedWallets() : [];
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
    <div className="wallet-menu" ref={box}>
      {wallet ? (
        <button className="btn ghost" onClick={() => setOpen(!open)}>
          {wallet.icon ? <img src={wallet.icon} alt="" width={16} height={16} /> : <span className="avatar" />}
          {short(wallet.address, 10, 4)}
        </button>
      ) : (
        <button className="btn" onClick={() => setOpen(!open)}>Connect wallet</button>
      )}
      {open && (
        <div className="menu">
          {wallet ? (
            <>
              <div className="menu-head">
                <div className="label">{wallet.name}</div>
                <div className="mono">{short(wallet.address, 18, 8)}</div>
                {purse && <div className="menu-bal">{units(purse.lovelace / 1_000_000n)} <span>test ADA</span></div>}
              </div>
              <button onClick={() => { navigator.clipboard?.writeText(wallet.address); setOpen(false); }}>Copy address</button>
              <button onClick={() => { onWallet(null); setOpen(false); }}>Disconnect</button>
            </>
          ) : (
            <>
              <div className="label menu-title">Choose a wallet</div>
              {found.map((w) => (
                <button key={w.id} onClick={() => pick(() => connectCip30(chain, w.id))}>
                  <img src={w.icon} alt="" width={20} height={20} /> {w.name}
                </button>
              ))}
              {chain.config.devnet && <button onClick={() => pick(() => connectDevnetWallet(chain))}><span className="avatar" /> Devnet test wallet</button>}
              {found.length === 0 && !chain.config.devnet && <p className="muted">No Cardano wallet found in this browser. Install Lace or Eternl and switch it to {chain.config.network}.</p>}
              {error && <p className="err">{error}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function PageHead({ eyebrow, title, lede }: { eyebrow: string; title: string; lede: string }) {
  return (
    <section className="page-head">
      <div className="eyebrow rise"><i />{eyebrow}</div>
      <h1 className="rise" style={{ "--i": 1 } as React.CSSProperties}>{title}</h1>
      <p className="lede rise" style={{ "--i": 2 } as React.CSSProperties}>{lede}</p>
    </section>
  );
}

/** A number that runs every animation frame (earnings tick in real time). */
function Ticker({ value, digits = 2 }: { value: () => number; digits?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const [whole, frac] = Math.max(0, value()).toFixed(digits).split(".");
      if (ref.current) {
        const w = units(BigInt(whole));
        const html = frac ? `${w}<span class="dec">.${frac}</span>` : w;
        if (ref.current.innerHTML !== html) ref.current.innerHTML = html;
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [value, digits]);
  return <span ref={ref} className="ticker" />;
}

// --------------------------------------------------------------------- hero

function Ring({ fraction, marker, center, label, live }: { fraction: number; marker?: number; center: string; label: string; live?: boolean }) {
  const r = 150;
  const c = 2 * Math.PI * r;
  const f = Math.min(1, Math.max(0, fraction));
  const angle = f * 2 * Math.PI - Math.PI / 2;
  return (
    <div className="ring rise" style={{ "--i": 2 } as React.CSSProperties}>
      <svg viewBox="-200 -200 400 400" aria-hidden="true">
        <defs>
          <linearGradient id="arc" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#2a4bd1" /><stop offset="1" stopColor="#a9c1ff" /></linearGradient>
          <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9" /></filter>
        </defs>
        {Array.from({ length: 96 }, (_, i) => {
          const a = (i / 96) * 2 * Math.PI;
          const long = i % 8 === 0;
          const r1 = 176, r2 = long ? 188 : 182;
          return <line key={i} x1={r1 * Math.cos(a)} y1={r1 * Math.sin(a)} x2={r2 * Math.cos(a)} y2={r2 * Math.sin(a)} stroke={i / 96 <= f ? "rgba(169,193,255,.55)" : "rgba(190,210,255,.13)"} strokeWidth={long ? 1.6 : 1} />;
        })}
        <circle r={r} fill="none" stroke="rgba(190,210,255,.07)" strokeWidth="14" />
        {f > 0.004 && (
          <>
            <circle className="arc" r={r} fill="none" stroke="url(#arc)" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${f * c} ${c}`} transform="rotate(-90)" filter="url(#soft)" opacity=".75" />
            <circle className="arc" r={r} fill="none" stroke="url(#arc)" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${f * c} ${c}`} transform="rotate(-90)" />
          </>
        )}
        {marker !== undefined && marker > 0 && marker < 1 && (
          <line x1={(r - 14) * Math.cos(marker * 2 * Math.PI - Math.PI / 2)} y1={(r - 14) * Math.sin(marker * 2 * Math.PI - Math.PI / 2)} x2={(r + 14) * Math.cos(marker * 2 * Math.PI - Math.PI / 2)} y2={(r + 14) * Math.sin(marker * 2 * Math.PI - Math.PI / 2)} stroke="#8a95ad" strokeWidth="1.5" />
        )}
        {f > 0.004 && <circle className="arc-dot" cx={r * Math.cos(angle)} cy={r * Math.sin(angle)} r="9" fill="#fff" />}
        <circle r="118" fill="none" stroke="rgba(190,210,255,.07)" strokeDasharray="2 6" />
        {live && (
          <g>
            <circle cx="0" cy="-118" r="3.5" fill="#a9c1ff" style={{ filter: "drop-shadow(0 0 6px #a9c1ff)" }} />
            <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="60s" repeatCount="indefinite" />
          </g>
        )}
      </svg>
      <div className="ring-center">
        <div className="ring-value">{center}</div>
        <div className="label">{label}</div>
      </div>
    </div>
  );
}

function Hero(props: {
  terms: CampaignTerms | null;
  snap: Snapshot | null;
  mine: Held[];
  reserved: bigint;
  now: number;
  clock: () => number;
  wallet: ConnectedWallet | null;
  hasCampaign: boolean;
  loading: boolean;
  busy: boolean;
  onLeave: () => void;
  onSponsor: () => void;
}) {
  const { terms, snap, mine, now, clock } = props;
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const total = useCallback(() => mineRef.current.reduce((s, p) => s + earnedFloat(p.datum, clock()), 0), [clock]);
  const potRef = useRef(0);
  potRef.current = snap ? Number(snap.pot) : 0;
  const pot = useCallback(() => potRef.current, []);
  const rewardName = terms ? hexToText(terms.rewardName) : "REWARD";
  const scroll = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  if (mine.length > 0 && terms) {
    const lead = mine.reduce((a, b) => (b.datum.amount > a.datum.amount ? b : a));
    const d = lead.datum;
    const rate = mine.reduce((s, p) => s + perSecond(p.datum, now), 0);
    const maxTotal = mine.reduce((s, p) => s + p.datum.maxReward, 0n);
    const span = d.end - d.since;
    const inCliff = now - d.since < d.cliff;
    return (
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow rise"><i />Your tenure · {mine.length === 1 ? `${units(d.amount)} ${hexToText(d.poolName)}` : `${mine.length} positions`}</div>
          <h1 className="hero-sub rise" style={{ "--i": 1 } as React.CSSProperties}>Earned so far, by the second</h1>
          <div className="big rise" style={{ "--i": 1 } as React.CSSProperties}><Ticker value={total} /><span className="unit">{rewardName}</span></div>
          <div className="hero-meta rise" style={{ "--i": 2 } as React.CSSProperties}>
            {inCliff && mine.length === 1 ? <span>Earning starts in <b>{duration(d.cliff - (now - d.since))}</b></span> : <span><b className="good">+{rate.toLocaleString("en-US", { maximumFractionDigits: 2 })}</b> per second</span>}
            {d.boosts.length > 0 && <NextStep boosts={d.boosts} stayed={now - d.since} />}
            <span>of {units(maxTotal)} reserved for you on chain</span>
          </div>
          <div className="ctas rise" style={{ "--i": 3 } as React.CSSProperties}>
            <button className="btn" onClick={() => scroll("pools")}>Add liquidity</button>
            {mine.length === 1 ? (
              <button className="btn ghost" disabled={props.busy} onClick={props.onLeave}>Leave and take {units(d.amount)} LP back</button>
            ) : (
              <button className="btn ghost" onClick={() => scroll("positions")}>See your positions</button>
            )}
          </div>
        </div>
        <Ring fraction={(now - d.since) / span} marker={d.cliff / span} center={duration(Math.max(0, now - d.since))} label={`Stayed of ${duration(span)}`} live={rate > 0} />
      </section>
    );
  }

  const total2 = snap ? Number(snap.pot + props.reserved) : 0;
  return (
    <section className="hero">
      <div className="hero-copy">
        <div className="eyebrow rise"><i />Liquidity campaigns on Cardano</div>
        <h1 className="hero-title rise" style={{ "--i": 1 } as React.CSSProperties}>Paid for staying,<br /><em>not for showing up.</em></h1>
        <p className="lede rise" style={{ "--i": 2 } as React.CSSProperties}>
          Lock LP tokens and your full reward is set aside on chain the moment you join. Earn by the second, at a rate that climbs the longer you stay. Leave whenever you like, or sell your seat and let the liquidity stay.
        </p>
        {snap && terms && (
          <div className="pot rise" style={{ "--i": 3 } as React.CSSProperties}>
            <div className="label">Reward budget in the pot</div>
            <div className="pot-value"><Ticker value={pot} digits={0} /><span className="unit">{rewardName}</span></div>
          </div>
        )}
        <div className="ctas rise" style={{ "--i": 4 } as React.CSSProperties}>
          {props.hasCampaign ? (
            <button className="btn" onClick={() => scroll("pools")}>{props.wallet ? "Join a pool" : "See the pools"}</button>
          ) : (
            <button className="btn" onClick={props.onSponsor}>Start a campaign</button>
          )}
          <button className="btn ghost" onClick={props.onSponsor}>Sponsor a campaign</button>
        </div>
        {props.loading && <div className="loading inline"><span className="spinner" />Reading the campaign</div>}
      </div>
      {snap && terms ? (
        <Ring
          fraction={total2 > 0 ? Number(props.reserved) / total2 : 0}
          center={total2 > 0 ? `${((Number(props.reserved) / total2) * 100).toFixed(1)}%` : "0%"}
          label="Of the budget reserved"
        />
      ) : (
        <Ring fraction={props.loading ? 0.24 : 0} center="—" label={props.loading ? "Reading the chain" : props.hasCampaign ? "Campaign not found" : "No campaign yet"} />
      )}
    </section>
  );
}

function Stats({ terms, snap, reserved, now }: { terms: CampaignTerms; snap: Snapshot; reserved: bigint; now: number }) {
  const rewardName = hexToText(terms.rewardName);
  const items: [string, string, string][] = [
    ["Reward budget left", compact(snap.pot), `${rewardName} in the pot`],
    ["Reserved for members", compact(reserved), `${snap.positions.length} open position${snap.positions.length === 1 ? "" : "s"}`],
    ["Joins close", now < terms.joinDeadline ? duration(terms.joinDeadline - now) : "Closed", dateTime(terms.joinDeadline)],
    ["Campaign ends", now < terms.end ? duration(terms.end - now) : "Ended", dateTime(terms.end)],
  ];
  return (
    <section className="stats">
      {items.map(([l, v, s], i) => (
        <div className="stat rise" key={l} style={{ "--i": i + 3 } as React.CSSProperties}>
          <div className="label">{l}</div>
          <div className="stat-value">{v}</div>
          <div className="stat-sub">{s}</div>
        </div>
      ))}
    </section>
  );
}

function HowItWorks() {
  const steps: [string, string][] = [
    ["Join", "Lock LP tokens in a pool. Your whole reward to the end of the campaign is reserved for you on chain, so the sponsor can't take it back."],
    ["Earn more for staying", "After a short cliff your reward grows every second, and the rate steps up the longer you stay. The curve is fixed when you join."],
    ["Leave, or sell your seat", "Joining gives you a seat token. Its holder can take the LP back at any time: what was earned vests, 2% goes to Tenure, the rest returns to the sponsor. Or pass the seat on, earnings and place on the curve included."],
  ];
  return (
    <section className="section">
      <div className="section-head"><h2>How Tenure works</h2></div>
      <div className="how">
        {steps.map(([t, b], i) => (
          <div className="how-step" key={t}>
            <div className="how-n">0{i + 1}</div>
            <h3>{t}</h3>
            <p>{b}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

// -------------------------------------------------------------------- pools

function Coin({ name }: { name: string }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const hue = name.endsWith("A") ? 226 : name.endsWith("B") ? 152 : h;
  return <span className="coin" style={{ "--h": hue } as React.CSSProperties} aria-hidden="true" />;
}

function Pools(props: {
  terms: CampaignTerms;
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
    <section className="section" id="pools">
      <div className="section-head">
        <h2>Pools</h2>
        <span className="note">Earning starts after {duration(terms.cliff)} · leaving vests your reward over {duration(terms.vestDuration)} · {Number(FEE_BPS) / 100}% fee on what you earn</span>
      </div>
      {terms.boosts.length > 0 && <Curve boosts={terms.boosts} span={terms.end - now} title="Loyalty curve: the rate every member earns, by how long they have stayed" />}
      <div className="table">
        <div className="tr th">
          <span>LP token</span>
          <span className="r">Earns per 1,000 LP a day</span>
          <span className="r">LP staying</span>
          <span className="r">Positions</span>
          <span className="r">In your wallet</span>
          <span />
        </div>
        {terms.pools.map((p) => {
          const id = p.policy + p.name;
          const inPool = snap.positions.filter((x) => x.datum.poolPolicy === p.policy && x.datum.poolName === p.name);
          const held = wallet ? props.purse.balances[unit(p.policy, p.name)] ?? 0n : null;
          const amt = parseWhole(amount);
          const reserve = amt && now < terms.end ? rewardFor(amt, p.rate, terms.boosts, terms.end - now) : 0n;
          const isOpen = open === id;
          return (
            <div className={`pool ${isOpen ? "open" : ""}`} key={id}>
              <div className="tr">
                <span className="tok">
                  <Coin name={hexToText(p.name)} />
                  <span><b>{hexToText(p.name)}</b><span className="mono">{short(p.policy, 6, 4)}</span></span>
                </span>
                <span className="r rate">{units((p.rate * 1000n) / 1_000_000n)}<small>{rewardName}</small></span>
                <span className="r">{units(inPool.reduce((s, x) => s + x.datum.amount, 0n))}</span>
                <span className="r">{inPool.length}</span>
                <span className="r">{held === null ? "—" : units(held)}</span>
                <span className="r">
                  <button className={`btn ${isOpen ? "ghost" : held && held > 0n ? "" : "ghost"} sm`} disabled={!wallet || closed} title={!wallet ? "Connect a wallet to join" : undefined} onClick={() => { setOpen(isOpen ? null : id); setAmount(""); }}>
                    {closed ? "Closed" : isOpen ? "Cancel" : "Join"}
                  </button>
                </span>
              </div>
              {isOpen && (
                <div className="join">
                  <label className="field">
                    <span className="label">LP to lock</span>
                    <div className="input">
                      <input inputMode="numeric" placeholder={`at least ${units(terms.minAmount)}`} value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
                      {held !== null && held > 0n && <button onClick={() => setAmount(held.toString())}>Max</button>}
                    </div>
                    {held !== null && held === 0n && <span className="hint">You hold no {hexToText(p.name)}. Mint test tokens below.</span>}
                  </label>
                  <div className="preview">
                    <div><span>Reserved for you if you stay to the end, at the top of the curve</span><b>{units(reserve)} {rewardName}</b></div>
                    <div><span>Earning starts after</span><b>{duration(terms.cliff)}</b></div>
                    <div><span>When you leave, your reward vests over</span><b>{duration(terms.vestDuration)}</b></div>
                    {reserve > snap.potMax && <div className="err">The pot can reserve at most {units(snap.potMax)} {rewardName} for one position: lock less, or wait for the sponsor to add budget.</div>}
                  </div>
                  <button
                    className="btn"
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
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- positions

function Track({ d, now }: { d: PositionDatum; now: number }) {
  const span = d.end - d.since;
  const pct = (t: number) => `${Math.min(100, Math.max(0, ((t - d.since) / span) * 100))}%`;
  const inCliff = now - d.since < d.cliff;
  return (
    <div className="track" aria-hidden="true">
      <div className={`track-fill ${inCliff ? "cliff" : ""}`} style={{ width: pct(now) }} />
      <div className="track-cliff" style={{ left: pct(d.since + d.cliff) }} />
      <div className="track-now" style={{ left: pct(now) }} />
    </div>
  );
}

/** "first 5 min", "from 15 min", "from 1 d" */
const stepLabel = (i: number, boosts: Boost[]) => (i === 0 ? `first ${duration(boosts[0]!.after)}` : `from ${duration(boosts[i - 1]!.after)}`);

/**
 * The loyalty curve as a staircase, one equal-width step per multiplier, so
 * minutes and days read side by side. With `stayed`, a position climbs it.
 */
function Curve({ boosts, span, stayed, title }: { boosts: Boost[]; span: number; stayed?: number; title?: string }) {
  const steps = [{ m: 1, from: 0, to: boosts[0]?.after ?? span }, ...boosts.map((b, i) => ({ m: b.bps / 10_000, from: b.after, to: boosts[i + 1]?.after ?? span }))];
  const top = steps[steps.length - 1]!.m;
  const at = stayed === undefined ? -1 : steps.findIndex((s, i) => stayed < s.to || i === steps.length - 1);
  return (
    <div className="curve" aria-label="Loyalty curve">
      {title && <div className="label curve-title">{title}</div>}
      <div className="curve-steps">
        {steps.map((s, i) => {
          const fill = stayed === undefined ? 0 : i < at ? 1 : i === at ? Math.min(1, Math.max(0, (stayed! - s.from) / Math.max(1, s.to - s.from))) : 0;
          return (
            <div className={`curve-step ${i === at ? "here" : ""} ${i < at ? "past" : ""}`} key={i}>
              <div className="curve-bar" style={{ height: `${28 + (s.m / top) * 72}%` }}>
                <i style={{ width: `${fill * 100}%` }} />
                <b>{times(s.m)}</b>
              </div>
              <span>{i === 0 ? stepLabel(0, boosts) : `from ${duration(s.from)}`}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** "2× in 9 min" or "top rate: 3×" */
function NextStep({ boosts, stayed }: { boosts: Boost[]; stayed: number }) {
  const next = boosts.find((b) => stayed <= b.after);
  return next ? (
    <span>now <b className="accent">{times(multiplier(boosts, stayed))}</b> · {times(next.bps / 10_000)} in <b>{duration(next.after - stayed)}</b></span>
  ) : (
    <span>top rate <b className="accent">{times(multiplier(boosts, stayed))}</b></span>
  );
}

// ------------------------------------------------------------------ results

/** What the campaign has bought, read from its exits and open positions. */
function Results({ chain, terms, snap, positionAddress, now }: { chain: Chain; terms: CampaignTerms; snap: Snapshot; positionAddress: string; now: number }) {
  const [exits, setExits] = useState<Awaited<ReturnType<typeof readExits>> | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => readExits(chain.provider, positionAddress).then((x) => live && setExits(x)).catch(() => live && setExits([]));
    load();
    const t = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [chain, positionAddress]);
  const rewardName = hexToText(terms.rewardName);
  if (!exits) return <div className="loading inline"><span className="spinner" />Reading the campaign's history</div>;
  const r: CampaignReport = campaignReport(terms, exits, snap.positions, now);
  const unspent = snap.pot + r.refunded;
  const items: [string, string, string][] = [
    ["Cost per LP-day", r.costPerLpDay ? compact(r.costPerLpDay) : "—", `${rewardName} per 1M LP per day stayed`],
    ["Paid for loyalty", r.earned > 0n ? times(r.effectiveMultiplier) : "—", "of the base rate, thanks to the curve"],
    ["Average stay", r.avgStayMs ? duration(r.avgStayMs) : "—", `${r.live} staying · ${r.exited} left`],
    ["Not spent", compact(unspent), `${rewardName}: ${compact(r.refunded)} refunded at exits, ${compact(snap.pot)} still in the pot`],
  ];
  return (
    <section className="section">
      <div className="section-head">
        <h2>Campaign results</h2>
        <span className="note">Read from the chain: every exit and every open position</span>
      </div>
      <section className="stats results">
        {items.map(([l, v, s], i) => (
          <div className="stat rise" key={l} style={{ "--i": i } as React.CSSProperties}>
            <div className="label">{l}</div>
            <div className="stat-value">{v}</div>
            <div className="stat-sub">{s}</div>
          </div>
        ))}
      </section>
      {r.reached.length > 0 && (
        <div className="card reached rise">
          <div className="label">How far up the curve members stayed</div>
          {r.reached.map((x) => (
            <div className="reach" key={x.after}>
              <span>Past {duration(x.after)} <b>{times(x.bps / 10_000)}</b></span>
              <div className="reach-bar"><i style={{ width: `${x.share * 100}%` }} /></div>
              <b>{Math.round(x.share * 100)}%</b>
            </div>
          ))}
          <p className="sub">Every unit of {rewardName} above was paid for time liquidity actually stayed. Whatever members did not earn went back to the sponsor.</p>
        </div>
      )}
    </section>
  );
}

function Positions(props: { positions: Held[]; now: number; clock: () => number; rewardName: string; busy: boolean; onLeave: (p: Held) => void; onSend: (p: Held, to: string) => void }) {
  const { now } = props;
  return (
    <section className="section" id="positions">
      <div className="section-head">
        <h2>Your position{props.positions.length === 1 ? "" : "s"}</h2>
        <span className="note">Rate and curve fixed when you joined · you hold the seat</span>
      </div>
      {props.positions.map((p) => (
        <PositionCard key={`${p.utxo.input.txHash}#${p.utxo.input.outputIndex}`} p={p} now={now} clock={props.clock} rewardName={props.rewardName} busy={props.busy} onLeave={props.onLeave} onSend={props.onSend} />
      ))}
    </section>
  );
}

function PositionCard({ p, now, clock, rewardName, busy, onLeave, onSend }: { p: Held; now: number; clock: () => number; rewardName: string; busy: boolean; onLeave: (p: Held) => void; onSend: (p: Held, to: string) => void }) {
  const d = p.datum;
  const [sending, setSending] = useState(false);
  const [to, setTo] = useState("");
  const toOk = /^addr(_test)?1[0-9a-z]{50,}$/.test(to.trim());
  const s = exitSplit(d, now, FEE_BPS);
  const inCliff = now - d.since < d.cliff;
  const value = useCallback(() => earnedFloat(d, clock()), [d, clock]);
  const share = (x: bigint) => (d.maxReward > 0n ? `${(Number(x) / Number(d.maxReward)) * 100}%` : "0%");
  return (
    <div className="card position rise">
      <div className="position-top">
        <div>
          <div className="label">Locked</div>
          <div className="pos-value">{units(d.amount)} {hexToText(d.poolName)}</div>
          <div className="sub">Joined {dateTime(d.since)} · base rate {units((d.rate * 1000n) / 1_000_000n)} per 1,000 LP a day{d.boosts.length > 0 ? `, now ${times(multiplier(d.boosts, now - d.since))}` : ""}</div>
        </div>
        <div className="r">
          <div className="label">Earned</div>
          <div className="pos-value accent"><Ticker value={value} digits={2} /></div>
          <div className="sub">of {units(d.maxReward)} {rewardName} reserved</div>
        </div>
      </div>
      {d.boosts.length > 0 ? <Curve boosts={d.boosts} span={d.end - d.since} stayed={now - d.since} /> : <Track d={d} now={now} />}
      <div className="legend">
        <span>{inCliff ? `Earning starts in ${duration(d.cliff - (now - d.since))}` : `Earning since ${dateTime(d.since + d.cliff)}`}</span>
        <span>Stayed {duration(Math.max(0, now - d.since))}</span>
        <span>Campaign ends {dateTime(d.end)}</span>
      </div>
      <div className="split">
        <div className="split-bar">
          <i className="seg net" style={{ width: share(s.net) }} />
          <i className="seg fee" style={{ width: share(s.fee) }} />
          <i className="seg back" style={{ flex: 1 }} />
        </div>
        <div className="kv"><div className="label k-net">Vests to you</div><div className="v">{units(s.net)}</div></div>
        <div className="kv"><div className="label k-fee">Fee {Number(FEE_BPS) / 100}%</div><div className="v">{units(s.fee)}</div></div>
        <div className="kv"><div className="label k-back">Back to sponsor</div><div className="v">{units(s.refund)}</div></div>
        <div className="pos-actions">
          <button className="btn" disabled={busy} onClick={() => onLeave(p)}>Leave now</button>
          <button className="btn ghost" disabled={busy} onClick={() => setSending(!sending)}>{sending ? "Cancel" : "Send seat"}</button>
        </div>
      </div>
      {sending && (
        <div className="seat-send rise">
          <p className="sub">
            Whoever holds the seat can leave this position and gets everything it has earned so far, plus its place on the curve. The liquidity stays put.
            Sell it for whatever you agree, or give it away; you can't take it back.
          </p>
          <div className="row">
            <div className="input grow"><input placeholder="addr_test1… address to receive the seat" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <button className="btn" disabled={busy || !toOk} onClick={() => onSend(p, to.trim())}>Send seat</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Locks(props: { locks: Vesting[]; now: number; clock: () => number; rewardName: string; busy: boolean; onClaim: (l: Vesting) => void }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>Vesting to you</h2>
        <span className="note">Claim what has vested at any time</span>
      </div>
      <div className="locks">
        {props.locks.map((l) => (
          <LockCard key={`${l.utxo.input.txHash}#${l.utxo.input.outputIndex}`} l={l} {...props} />
        ))}
      </div>
    </section>
  );
}

function LockCard({ l, now, clock, rewardName, busy, onClaim }: { l: Vesting; now: number; clock: () => number; rewardName: string; busy: boolean; onClaim: (l: Vesting) => void }) {
  const span = Math.max(1, l.end - l.start);
  const claimableAt = useCallback(
    (t: number) => {
      const done = Math.min(Math.max(t - l.start, 0), span);
      return (Number(l.total) * done) / span - Number(l.total - l.held);
    },
    [l, span],
  );
  const value = useCallback(() => Math.max(0, claimableAt(clock())), [claimableAt, clock]);
  const t = Math.min(Math.max(now - l.start, 0), span);
  return (
    <div className="card lock rise">
      <div>
        <div className="label">Claimable now</div>
        <div className="pos-value good"><Ticker value={value} digits={0} /><span className="unit">{rewardName}</span></div>
        <div className="sub">{units(l.held)} of {units(l.total)} left in the lock · {now >= l.end ? "fully vested" : `fully vested in ${duration(l.end - now)}`}</div>
        <div className="mini-track"><i style={{ width: `${(t / span) * 100}%` }} /></div>
      </div>
      <button className="btn" disabled={busy || claimableAt(now) < 1} onClick={() => onClaim(l)}>Claim</button>
    </div>
  );
}

// ------------------------------------------------------------------ sponsor

function SponsorDesk(props: {
  terms: CampaignTerms;
  state: CampaignState;
  pot: bigint;
  reserved: bigint;
  balance: bigint;
  now: number;
  busy: boolean;
  onFund: (amount: bigint) => void;
  onPropose: (t: CampaignTerms) => void;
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
  const pending = state.pending;
  return (
    <section className="section">
      <div className="section-head"><h2>Your campaign</h2><span className="note">You are the sponsor</span></div>
      <div className="desk">
        <div className="card desk-block rise">
          <div className="label">Reward budget</div>
          <div className="pos-value">{units(props.pot)}<span className="unit">{rewardName}</span></div>
          <div className="sub">{units(props.reserved)} reserved for members · {units(props.balance)} in your wallet</div>
          <div className="row">
            <div className="input grow"><input inputMode="numeric" placeholder="Amount to add" value={fund} onChange={(e) => setFund(e.target.value)} /></div>
            <button className="btn" disabled={props.busy || !amt || amt > props.balance} onClick={() => amt && props.onFund(amt)}>Add budget</button>
          </div>
          <button className="btn ghost wide" disabled={props.busy || props.pot === 0n} onClick={props.onWithdraw}>Withdraw what members have not reserved</button>
        </div>
        <div className="card desk-block rise" style={{ "--i": 1 } as React.CSSProperties}>
          <div className="label">Terms</div>
          <p className="sub">Changes go out as a proposal and apply after the notice period, so members see them coming. Open positions keep their rate.</p>
          {terms.pools.map((p, i) => (
            <label className="rate-edit" key={p.policy + p.name}>
              <span className="tok"><Coin name={hexToText(p.name)} /><b>{hexToText(p.name)}</b></span>
              <div className="input"><input inputMode="numeric" value={rates[i] ?? ""} onChange={(e) => setRates(rates.map((r, j) => (j === i ? e.target.value : r)))} /></div>
              <span className="hint">= {units(((parseWhole(rates[i] ?? "") ?? 0n) * 1000n) / 1_000_000n)} per 1,000 LP a day</span>
            </label>
          ))}
          <label className="switch">
            <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
            <span className="knob" />
            Pause new joins
          </label>
          {pending && (
            <div className="pending">
              <div className="label">Proposal waiting</div>
              <div className="sub">
                {pending.terms.pools.map((p) => `${hexToText(p.name)} ${units((p.rate * 1000n) / 1_000_000n)}`).join(" · ")}
                {pending.terms.paused ? " · paused" : ""}
              </div>
            </div>
          )}
          <div className="row">
            <button className="btn" disabled={props.busy || !changed || Boolean(pending)} onClick={() => props.onPropose(next)}>Propose</button>
            {pending && (
              <button className="btn ghost" disabled={props.busy || now < pending.applyAfter} onClick={props.onApply}>
                {now < pending.applyAfter ? `Apply in ${duration(pending.applyAfter - now)}` : "Apply the proposal"}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function TestTokens(props: { chain: Chain; purse: Purse; busy: boolean; onMint: (lp: bigint, reward: bigint) => void; onTopup: () => void }) {
  const policy = demoPolicy().policyId;
  const bal = (name: string) => props.purse.balances[unit(policy, name)] ?? 0n;
  return (
    <section className="section">
      <div className="section-head">
        <h2>Test tokens</h2>
        <span className="note">{units(props.purse.lovelace / 1_000_000n)} test ADA in your wallet</span>
      </div>
      <div className="card tokens rise">
        <p className="sub">
          The demo campaign pays REWARD for locking LP_A or LP_B. Both are free test tokens under an open policy, so anyone can try every step.
          {!props.chain.config.devnet && " You need a little test ADA for fees: the Cardano testnet faucet sends it."}
        </p>
        <div className="chips">
          {[DEMO_NAMES.lpA, DEMO_NAMES.lpB, DEMO_NAMES.reward].map((n) => (
            <span className="chip" key={n}><Coin name={hexToText(n)} />{hexToText(n)} <b>{units(bal(n))}</b></span>
          ))}
        </div>
        <div className="row">
          {props.chain.config.devnet && props.chain.config.faucet && <button className="btn ghost" onClick={props.onTopup}>Get 10,000 devnet ADA</button>}
          <button className="btn ghost" disabled={props.busy} onClick={() => props.onMint(100_000_000n, 0n)}>Mint 100M of each LP</button>
          <button className="btn ghost" disabled={props.busy} onClick={() => props.onMint(0n, 10_000_000_000n)}>Mint 10B REWARD</button>
        </div>
      </div>
    </section>
  );
}

function Launch(props: { busy: boolean; hasCampaign: boolean; onLaunch: (budget: bigint, noticeMs: number) => void; onReset?: () => void }) {
  const [budget, setBudget] = useState("5000000000");
  const [notice, setNotice] = useState("2");
  const b = parseWhole(budget);
  return (
    <section className="section">
      <div className="section-head"><h2>Start a campaign</h2><span className="note">{props.hasCampaign ? "Yours will replace the one shown here" : "Anyone can sponsor one"}</span></div>
      <div className="card launch rise">
        <div className="launch-terms">
          {[["LP_A earns", "1,000 / 1,000 LP a day"], ["LP_B earns", "2,000 / 1,000 LP a day"], ["Cliff", "1 min"], ["Vesting", "10 min"], ["Joins open", "7 days"], ["Ends in", "14 days"]].map(([k, v]) => (
            <div key={k}><div className="label">{k}</div><div className="v">{v}</div></div>
          ))}
        </div>
        <div className="row">
          <label className="field grow">
            <span className="label">Budget in REWARD</span>
            <div className="input"><input inputMode="numeric" value={budget} onChange={(e) => setBudget(e.target.value)} /></div>
          </label>
          <label className="field">
            <span className="label">Notice before changes apply (min)</span>
            <div className="input"><input inputMode="numeric" value={notice} onChange={(e) => setNotice(e.target.value)} /></div>
          </label>
          <button className="btn launch-btn" disabled={props.busy || b === null} onClick={() => b !== null && props.onLaunch(b, Number(notice || "0") * 60_000)}>Launch campaign</button>
        </div>
        {props.onReset && <button className="link" onClick={props.onReset}>Go back to the default campaign</button>}
      </div>
    </section>
  );
}

// -------------------------------------------------------------------- proof

function ActivityLog({ chain, items }: { chain: Chain; items: Activity[] }) {
  return (
    <section className="section">
      <div className="section-head"><h2>Your transactions</h2><span className="note">This session</span></div>
      {items.length === 0 ? (
        <div className="card empty">Transactions you sign here show up with a link to the explorer.</div>
      ) : (
        <div className="table">
          {items.map((a) => {
            const href = a.hash ? explorerTx(chain, a.hash) : null;
            return (
              <div className={`tr activity ${a.state}`} key={a.id}>
                <span className="act"><i className="dot" />{a.label}</span>
                <span className="muted">{a.state === "done" ? "Confirmed" : a.note}</span>
                <span className="r mono">{a.hash && (href ? <a href={href} target="_blank" rel="noreferrer">{short(a.hash, 10, 6)} ↗</a> : short(a.hash, 10, 6))}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Addresses({ chain, bound, deployment }: { chain: Chain; bound: ReturnType<typeof campaignFor>; deployment: Deployment }) {
  const rows: [string, string, string, boolean][] = [
    ["Campaign Settings", "Policy of the Settings token (contracts-library)", bound.settings.ref.policyId, false],
    ["Campaign Settings", "Holds the terms and any pending proposal", bound.settings.ref.address, true],
    ["Position and seat tokens", "Two per position: the state token stays inside it, the seat goes to the member and lets its holder exit; both burn on exit", bound.contract.positionPolicy, false],
    ["Positions", "Locked LP with each member's reserved reward", bound.contract.positionAddress, true],
    ["Reward pot", "The sponsor's unreserved budget", bound.contract.potAddress, true],
    ["Vesting locks", "Earned reward, vesting to members", bound.contract.vestingAddress, true],
    ["Fee key", "Receives the 2% fee on earnings", deployment.feeKey, false],
  ];
  return (
    <section className="section">
      <div className="section-head"><h2>Contracts and addresses</h2>{!chain.config.devnet && <span className="note">Links open the preprod explorer</span>}</div>
      <div className="table">
        {rows.map(([title, about, value, isAddr]) => {
          const href = isAddr ? explorerAddress(chain, value) : null;
          return (
            <div className="tr addr" key={value}>
              <span><b>{title}</b><span className="muted">{about}</span></span>
              <span className="mono">{href ? <a href={href} target="_blank" rel="noreferrer">{value}</a> : value}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Toasts({ chain, items, tick }: { chain: Chain; items: Activity[]; tick: number }) {
  const shown = items.filter((a) => a.state === "working" || tick - a.at < 9000).slice(0, 3);
  return (
    <div className="toasts" aria-live="polite">
      {shown.map((a) => {
        const href = a.hash ? explorerTx(chain, a.hash) : null;
        return (
          <div className={`toast ${a.state}`} key={a.id}>
            {a.state === "working" ? <span className="spinner" /> : <i className="dot" />}
            <div>
              <div className="toast-title">{a.label}</div>
              <div className="toast-note">
                {a.state === "done" ? "Confirmed on chain" : a.note}
                {href && a.state === "done" && <> · <a href={href} target="_blank" rel="noreferrer">View</a></>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
