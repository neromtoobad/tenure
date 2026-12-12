import {
  applyParamsToScript,
  deserializeAddress,
  type Asset,
  type BuiltTx,
  deserializeDatum,
  guard,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  mint,
  type NetworkInput,
  networkConfig,
  output,
  pubKeyAddress,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  spend,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  claimParts,
  lockParts,
  type VestingDatum,
  vestingScript,
  vestingScriptAddress,
} from "@contracts-library/meshjs";

import { blake2b } from "@noble/hashes/blake2b";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  type CampaignTerms,
  exitSplit,
  outRefData,
  type PositionDatum,
  positionFromCbor,
  positionToData,
  rewardFor,
  unit,
} from "./terms.js";

// Tenure's transactions, built with Mesh parts. No Node-only dependencies, so
// a frontend can import it. The blueprint is bundled at build time from
// ../blueprint/plutus.json (scripts/bundle-blueprint.mjs). See spec/tenure.md.

export const LANGUAGE_VERSION = "V3" as const;

/** Tenure's fee: 2% of every reward paid. */
export const FEE_BPS = 200n;

/** Min-ADA put in the pot, fee and refund outputs Tenure creates. */
const MIN_ADA = 2_000_000n;

/** ADA held by a position (its datum is large); the owner gets it back on exit. */
const POSITION_ADA = 3_000_000n;

/** How long a join stays valid; its position starts when it expires. */
const JOIN_TTL_MS = 120_000;

/** Hash of the library's linear vesting validator, which holds every exit's reward. */
export const VESTING_HASH = resolveScriptHash(vestingScript().code, "V3");

/** Shape of the CIP-57 blueprint; only the fields read here are named. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Reads chain state and submits. Give the wallet the same provider object. */
export type ChainIO = IFetcher & ISubmitter;

/** A Settings instance: its NFT and the address of the UTxO holding it. */
export type SettingsRef = { policyId: string; tokenName: string; address: string };

/** Find "<validator>.<purpose>" in a blueprint, whatever the module is called. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const v = blueprint.validators.find((x) => x.title === suffix || x.title.endsWith(`.${suffix}`));
  if (!v) {
    const known = blueprint.validators.map((x) => x.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return v.compiledCode;
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** The compiled position and pot validators bundled at build time. */
export function getBundledValidators(): { position: string; pot: string } {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled. Build the on-chain component (it writes " +
        "../blueprint/plutus.json), then the off-chain `just build`.",
    );
  }
  return {
    position: findValidator(bundledBlueprint, "position.mint"),
    pot: findValidator(bundledBlueprint, "pot.spend"),
  };
}

/** The UTxO holding the Settings NFT, or undefined. */
export async function findSettingsUtxo(fetcher: IFetcher, s: SettingsRef): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(s.address, s.policyId + s.tokenName);
  return utxos.find((u) => u.output.plutusData !== undefined);
}

/** The quantity of `u` in a UTxO. */
export function quantityOf(utxo: UTxO, u: string): bigint {
  return utxo.output.amount
    .filter((a) => a.unit === u)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

/** Add `quantity` of `u` to an asset list. */
function addAsset(assets: Asset[], u: string, quantity: bigint): Asset[] {
  const out = assets.map((a) => ({ ...a }));
  const hit = out.find((a) => a.unit === u);
  if (hit) hit.quantity = (BigInt(hit.quantity) + quantity).toString();
  else out.push({ unit: u, quantity: quantity.toString() });
  return out.filter((a) => BigInt(a.quantity) !== 0n);
}

/** Assets holding `quantity` of `u` and enough ADA to exist. */
function withMinAda(u: string, quantity: bigint): Asset[] {
  if (u === "lovelace") {
    return [{ unit: "lovelace", quantity: (quantity > MIN_ADA ? quantity : MIN_ADA).toString() }];
  }
  return [
    { unit: "lovelace", quantity: MIN_ADA.toString() },
    { unit: u, quantity: quantity.toString() },
  ];
}

type J = { constructor?: number | bigint; fields?: J[]; int?: number | bigint; bytes?: string; list?: J[] };

/** Decode a library vesting lock's inline datum. */
export function vestingFromCbor(datumCbor: string): VestingDatum {
  const v = deserializeDatum<J>(datumCbor);
  const f = v.fields ?? [];
  const cred = (c: J | undefined) => ({
    kind: Number(c?.constructor) === 0 ? ("key" as const) : ("script" as const),
    hash: c?.fields?.[0]?.bytes ?? "",
  });
  return {
    beneficiary: cred(f[0]),
    locker: cred(f[1]),
    vesting: (f[2]?.list ?? []).map((a) => ({
      policyId: a.fields?.[0]?.bytes ?? "",
      assetName: a.fields?.[1]?.bytes ?? "",
      total: BigInt(a.fields?.[2]?.int ?? 0),
    })),
    startTime: Number(f[3]?.int),
    endTime: Number(f[4]?.int),
    recoveryTime: Number(f[5]?.int),
  };
}

export type TenureInput = {
  provider: ChainIO;
  network: NetworkInput;
  /** The wallet that pays, signs and gets the change. */
  wallet: TxWallet;
  /** The campaign's Settings instance. */
  settings: SettingsRef;
  /** Tenure's fee key (payment key hash). */
  feeKey: string;
  /**
   * The sponsor's wallet address, where exits send the unearned refund. The
   * validator checks only its payment key, so a full (staked) address works
   * and shows up in the sponsor's wallet. Without it, or if its payment key is
   * not the position's sponsor, the refund goes to the key's bare address.
   */
  sponsorAddress?: string;
  /** How long a join stays valid (ms); its position starts when it expires. Default 120 s. */
  joinTtlMs?: number;
};

export class TenureContract {
  readonly positionScript: string;
  readonly positionPolicy: string;
  readonly positionAddress: string;
  readonly potScript: string;
  readonly potAddress: string;
  readonly vestingAddress: string;
  private readonly networkId: number;
  private readonly builder: TxBuilder;

  constructor(private readonly input: TenureInput) {
    const v = getBundledValidators();
    this.networkId = networkConfig(input.network).networkId;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    const s = input.settings;
    this.positionScript = applyParamsToScript(v.position, [
      s.policyId,
      s.tokenName,
      VESTING_HASH,
      input.feeKey,
      FEE_BPS,
    ]);
    this.positionPolicy = resolveScriptHash(this.positionScript, LANGUAGE_VERSION);
    this.positionAddress = this.builder.scriptAddress({ code: this.positionScript, version: LANGUAGE_VERSION });
    this.potScript = applyParamsToScript(v.pot, [s.policyId, s.tokenName, this.positionPolicy]);
    this.potAddress = this.builder.scriptAddress({ code: this.potScript, version: LANGUAGE_VERSION });
    this.vestingAddress = vestingScriptAddress(this.networkId);
  }

  private sponsorAddressFor(sponsor: string): string {
    const given = this.input.sponsorAddress;
    if (given && deserializeAddress(given).pubKeyHash === sponsor) return given;
    return this.keyAddress(sponsor);
  }

  private keyAddress(keyHash: string): string {
    return serializeAddressObj(pubKeyAddress(keyHash), this.networkId);
  }

  private async settingsUtxo(): Promise<UTxO> {
    const u = await findSettingsUtxo(this.input.provider, this.input.settings);
    if (!u) throw new Error("Settings UTxO not found: launch the campaign first");
    return u;
  }

  private async now(): Promise<number> {
    const block = await this.input.provider.get("blocks/latest");
    return Number(block.time) * 1000;
  }

  // ---------------------------------------------------------------- reads

  async pots(): Promise<UTxO[]> {
    return this.input.provider.fetchAddressUTxOs(this.potAddress);
  }

  async positions(): Promise<{ utxo: UTxO; datum: PositionDatum }[]> {
    const utxos = await this.input.provider.fetchAddressUTxOs(this.positionAddress);
    return utxos
      .filter((u) => u.output.plutusData)
      .map((u) => ({ utxo: u, datum: positionFromCbor(u.output.plutusData!) }));
  }

  /** Library vesting locks whose beneficiary is `ownerKey`. */
  async vestingLocks(ownerKey: string): Promise<{ utxo: UTxO; datum: VestingDatum }[]> {
    const utxos = await this.input.provider.fetchAddressUTxOs(this.vestingAddress);
    const out: { utxo: UTxO; datum: VestingDatum }[] = [];
    for (const u of utxos) {
      if (!u.output.plutusData) continue;
      try {
        const d = vestingFromCbor(u.output.plutusData);
        if (d.beneficiary.kind === "key" && d.beneficiary.hash === ownerKey) out.push({ utxo: u, datum: d });
      } catch {
        // not a lock we can read
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- sponsor

  /** Fund the pot with `budget` of the reward asset, split over `count` UTxOs. */
  async fund(terms: CampaignTerms, budget: bigint, count = 1): Promise<BuiltTx> {
    const u = unit(terms.rewardPolicy, terms.rewardName);
    const each = budget / BigInt(count);
    const parts = Array.from({ length: count }, () =>
      output({
        address: this.potAddress,
        value: withMinAda(u, each),
        datum: { type: "inline", data: mConStr0([]) },
      }),
    );
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  /** Take back pot UTxOs (the unreserved budget). Sponsor only. */
  async withdraw(terms: CampaignTerms, pots: UTxO[]): Promise<BuiltTx> {
    return this.builder.build(
      [
        ...pots.map((utxo) =>
          spend.plutus({
            utxo,
            script: { code: this.potScript, version: LANGUAGE_VERSION },
            redeemer: { data: mConStr1([]) },
          }),
        ),
        referenceInput({ utxo: await this.settingsUtxo() }),
        guard.pubKey({ keyHash: terms.sponsor }),
      ],
      { payer: this.input.wallet },
    );
  }

  // ---------------------------------------------------------------- member

  /**
   * Join with `amount` of the pool's LP token. The position starts when the
   * transaction's validity ends, and the chain moves its full reward out of
   * the pot into the position.
   */
  async join(
    terms: CampaignTerms,
    pool: { policy: string; name: string },
    amount: bigint,
  ): Promise<{ built: BuiltTx; datum: PositionDatum; seat: string }> {
    const listed = terms.pools.find((p) => p.policy === pool.policy && p.name === pool.name);
    if (!listed) throw new Error("This LP token is not in the campaign");
    const now = await this.now();
    const until = now + (this.input.joinTtlMs ?? JOIN_TTL_MS);
    const since = until;
    const maxReward = rewardFor(amount, listed.rate, terms.boosts, terms.end - since);
    if (maxReward <= 0n) throw new Error("Nothing left to earn in this campaign");

    const rewardUnit = unit(terms.rewardPolicy, terms.rewardName);
    const pot = (await this.pots()).find((u) => quantityOf(u, rewardUnit) >= maxReward);
    if (!pot) throw new Error("No pot UTxO holds enough reward for this position");

    const { utxos, changeAddress } = await this.builder.readPayer(this.input.wallet);
    const seed = utxos[0];
    if (!seed) throw new Error("No UTxOs found in wallet");
    const id = positionId(seed.txHash, seed.outputIndex);
    const stateName = STATE_PREFIX + id;
    const seatName = SEAT_PREFIX + id;

    const datum: PositionDatum = {
      sponsor: terms.sponsor,
      poolPolicy: pool.policy,
      poolName: pool.name,
      amount,
      rewardPolicy: terms.rewardPolicy,
      rewardName: terms.rewardName,
      rate: listed.rate,
      boosts: terms.boosts,
      since,
      end: terms.end,
      cliff: terms.cliff,
      vestDuration: terms.vestDuration,
      recoveryGrace: terms.recoveryGrace,
      maxReward,
    };

    let positionValue: Asset[] = [{ unit: "lovelace", quantity: POSITION_ADA.toString() }];
    positionValue = addAsset(positionValue, unit(pool.policy, pool.name), amount);
    positionValue = addAsset(positionValue, rewardUnit, maxReward);
    positionValue = addAsset(positionValue, this.positionPolicy + stateName, 1n);

    const potValue = addAsset(pot.output.amount, rewardUnit, -maxReward);

    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed }),
        spend.plutus({
          utxo: pot,
          script: { code: this.potScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) },
        }),
        mint.plutus({
          script: { code: this.positionScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([outRefData(seed.txHash, seed.outputIndex)]) },
          assets: { [stateName]: 1n, [seatName]: 1n },
        }),
        output({
          address: this.positionAddress,
          value: positionValue,
          datum: { type: "inline", data: positionToData(datum) },
        }),
        // The seat: whoever holds it can exit the position.
        output({
          address: changeAddress,
          value: [
            { unit: "lovelace", quantity: SEAT_ADA.toString() },
            { unit: this.positionPolicy + seatName, quantity: "1" },
          ],
        }),
        output({
          address: this.potAddress,
          value: potValue,
          datum: { type: "inline", data: mConStr0([]) },
        }),
        referenceInput({ utxo: await this.settingsUtxo() }),
        validity({ from: now, until }),
      ],
      { payer: this.input.wallet },
    );
    return { built, datum, seat: this.positionPolicy + seatName };
  }

  /** The unit of a position's seat token, from the state token it holds. */
  seatOf(position: UTxO): string {
    const state = position.output.amount.find((a) => a.unit.startsWith(this.positionPolicy + STATE_PREFIX));
    if (!state) throw new Error("Not a Tenure position");
    return this.positionPolicy + SEAT_PREFIX + state.unit.slice(58);
  }

  /** The positions whose seats sit in this contract's wallet. */
  async seats(): Promise<{ utxo: UTxO; datum: PositionDatum; seat: string; seatUtxo: SeatUtxo }[]> {
    const { utxos } = await this.builder.readPayer(this.input.wallet);
    const held = new Map<string, SeatUtxo>();
    for (const u of utxos)
      for (const name of Object.keys(u.value)) if (name.startsWith(this.positionPolicy + SEAT_PREFIX)) held.set(name, u);
    return (await this.positions())
      .map((p) => ({ ...p, seat: this.seatOf(p.utxo) }))
      .filter((p) => held.has(p.seat))
      .map((p) => ({ ...p, seatUtxo: held.get(p.seat)! }));
  }

  /**
   * Hand a position's seat to `toAddress`: by sale or as a gift. The
   * liquidity stays where it is; the new holder is the only one who can exit.
   */
  async transferSeat(position: UTxO, toAddress: string): Promise<BuiltTx> {
    const seat = this.seatOf(position);
    const mine = (await this.seats()).find((p) => p.seat === seat);
    if (!mine) throw new Error("This wallet does not hold the seat");
    return this.builder.build(
      [
        spend.pubKey({ utxo: mine.seatUtxo }),
        output({
          address: toAddress,
          value: [
            { unit: "lovelace", quantity: SEAT_ADA.toString() },
            { unit: seat, quantity: "1" },
          ],
        }),
      ],
      { payer: this.input.wallet },
    );
  }

  /**
   * Leave: burn the state token and the seat this wallet holds, take the LP
   * back, vest the reward for the time stayed to the seat holder, pay the fee
   * and return the rest to the sponsor.
   */
  async exit(
    position: UTxO,
    /**
     * Tests only: replace parts of the split to build a dishonest exit (skip
     * the fee, short the sponsor), or leave the seat out (`withoutSeat`), so
     * the validator can be shown to refuse it on chain.
     */
    tamper?: Partial<ReturnType<typeof exitSplit>> & { withoutSeat?: boolean },
  ): Promise<{ built: BuiltTx; split: ReturnType<typeof exitSplit>; now: number }> {
    const { withoutSeat, ...cheat } = tamper ?? {};
    const d = positionFromCbor(position.output.plutusData!);
    const seat = this.seatOf(position);
    const mine = withoutSeat ? undefined : (await this.seats()).find((p) => p.seat === seat);
    if (!mine && !withoutSeat) throw new Error("This wallet does not hold the position's seat");
    const holderAddress = mine ? mine.seatUtxo.address : (await this.builder.readPayer(this.input.wallet)).changeAddress;
    const holder = deserializeAddress(holderAddress).pubKeyHash;
    if (!holder) throw new Error("The seat sits at an address without a payment key");
    const id = seat.slice(58);
    const now = await this.now();
    const split = { ...exitSplit(d, now, FEE_BPS), ...cheat };
    const rewardUnit = unit(d.rewardPolicy, d.rewardName);
    const tag = outRefData(position.input.txHash, position.input.outputIndex);

    const built = await this.builder.build(
      [
        spend.plutus({
          utxo: position,
          script: { code: this.positionScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([holder]) },
        }),
        mine && spend.pubKey({ utxo: mine.seatUtxo }),
        mint.plutus({
          script: { code: this.positionScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: mine ? { [STATE_PREFIX + id]: -1n, [SEAT_PREFIX + id]: -1n } : { [STATE_PREFIX + id]: -1n },
        }),
        split.net > 0n &&
          lockParts({
            datum: {
              beneficiary: { kind: "key", hash: holder },
              locker: { kind: "key", hash: d.sponsor },
              vesting: [{ policyId: d.rewardPolicy, assetName: d.rewardName, total: split.net }],
              startTime: now,
              endTime: now + d.vestDuration,
              recoveryTime: now + d.vestDuration + d.recoveryGrace,
            },
            networkId: this.networkId,
            minUtxoLovelace: MIN_ADA,
          }),
        split.fee > 0n &&
          output({
            address: this.keyAddress(this.input.feeKey),
            value: withMinAda(rewardUnit, split.fee),
            datum: { type: "inline", data: tag },
          }),
        split.refund > 0n &&
          output({
            address: this.sponsorAddressFor(d.sponsor),
            value: withMinAda(rewardUnit, split.refund),
            datum: { type: "inline", data: tag },
          }),
        validity({ from: now }),
      ],
      { payer: this.input.wallet },
    );
    return { built, split, now };
  }

  /** Claim what has vested in a library vesting lock. */
  async claim(lock: UTxO): Promise<BuiltTx> {
    const datum = vestingFromCbor(lock.output.plutusData!);
    const now = await this.now();
    return this.builder.build(claimParts({ vestingUtxo: lock, datum, validFrom: now, minUtxoLovelace: MIN_ADA }), {
      payer: this.input.wallet,
    });
  }
}

/** A wallet UTxO as the builder reads it. */
type SeatUtxo = Awaited<ReturnType<TxBuilder["readPayer"]>>["utxos"][number];

/** State tokens stay in a position; seat tokens go to whoever may exit it. */
export const STATE_PREFIX = "00";
export const SEAT_PREFIX = "01";

/** ADA sent with a seat token. */
export const SEAT_ADA = 1_500_000n;

/** A position's id: blake2b-224 of the CBOR of the seed output reference. */
export function positionId(txHash: string, outputIndex: number): string {
  return blake2b224Hex(outRefCbor(txHash, outputIndex));
}

// CBOR of `Constr 0 [bytes(32), int]` exactly as Aiken's `cbor.serialise`
// writes it: tag 121, an indefinite-length list, a 32-byte string, an uint.
function outRefCbor(txHash: string, outputIndex: number): string {
  return `d8799f5820${txHash}${cborUint(outputIndex)}ff`;
}

function cborUint(n: number): string {
  const hex = (v: number, bytes: number) => v.toString(16).padStart(bytes * 2, "0");
  if (n < 24) return hex(n, 1);
  if (n < 0x100) return `18${hex(n, 1)}`;
  if (n < 0x10000) return `19${hex(n, 2)}`;
  return `1a${hex(n, 4)}`;
}

function blake2b224Hex(hexInput: string): string {
  const bytes = Uint8Array.from(hexInput.match(/../g)!.map((h) => parseInt(h, 16)));
  return Array.from(blake2b(bytes, { dkLen: 28 }))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
