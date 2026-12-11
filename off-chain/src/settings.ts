import {
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import { findSettingsUtxo, type ChainIO, type SettingsRef } from "./contract.js";
import { campaignSettingsData, campaignSettingsFromJson, type CampaignTerms } from "./terms.js";

// Version note: @contracts-library/meshjs (package.json) ships the Settings
// validator that the on-chain code reads through contracts-library-aiken
// (../on-chain/aiken.toml). Bump the two together.
//
// A Tenure campaign's terms live in one Settings instance of the
// contracts-library (beta), as `CampaignSettings { terms }`. Changing them takes
// two transactions: `propose` writes the new terms as pending (public, on
// chain), and `apply` makes them current once `applyDelay` ms have passed since
// the proposal's validity window closed. Positions copy the terms at join, so a
// change only reaches members who join after it.

/** How long a propose transaction stays valid. Apply waits for it to end. */
export const PROPOSE_TTL_MS = 180_000;

/** The chain's "now": the latest block's time (POSIX ms), on a whole second. */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}

/**
 * Everything needed to re-derive a campaign's Settings instance: its one-shot
 * seed, the key that may propose and apply changes (the sponsor's), and the
 * notice period. Persist it (see `saveDeployment` in ./node.ts).
 */
export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
};

/** The current terms and any pending change. */
export type CampaignState = {
  terms: CampaignTerms;
  pending: { terms: CampaignTerms; applyAfter: number } | null;
};

export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** The typed Settings script: it only accepts `Constr(0, [_])` values. */
export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

/** The Settings NFT and address both Tenure validators are bound to. */
export function settingsRefFor(deployment: SettingsDeployment, networkId: number): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

type PlutusJson = { constructor?: number | bigint; fields?: PlutusJson[]; int?: number | bigint };

function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  const c = value?.constructor;
  return (typeof c === "number" || typeof c === "bigint") && Number(c) === 0
    ? (value?.fields?.[0] ?? null)
    : null;
}

/** Decode the Settings UTxO's inline datum. */
export function decodeSettings(datumCbor: string): { state: CampaignState; datum: SettingsDatum } {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const terms = campaignSettingsFromJson(current as never);
  const nextValue = decodeOption(next);
  const nextApplyValue = decodeOption(nextApply);
  const pending =
    nextValue && nextApplyValue?.int !== undefined
      ? { terms: campaignSettingsFromJson(nextValue as never), applyAfter: Number(nextApplyValue.int) }
      : null;
  return {
    state: { terms, pending },
    datum: {
      current: campaignSettingsData(terms),
      next: pending ? campaignSettingsData(pending.terms) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/** The payment key hash behind an address. */
export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The address has no payment key");
  return pubKeyHash;
}

export type SettingsInput = {
  /** Reads chain state and submits. Give the wallet the same provider object. */
  provider: ChainIO;
  /** The sponsor's wallet: it pays, signs, and holds the key that may change the terms. */
  wallet: TxWallet;
  /** "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** How long a propose transaction stays valid (ms). Default PROPOSE_TTL_MS. */
  proposeTtlMs?: number;
};

/**
 * Build the transaction that launches a campaign's Settings instance with
 * `terms`, owned by the wallet's key. `terms.sponsor` must be that key. Returns
 * the built, UNSIGNED transaction and the deployment to persist once submitted.
 */
export async function launchCampaign(
  input: SettingsInput & { terms: CampaignTerms; applyDelay: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const authKeyHash = paymentKeyHash(changeAddress);
  if (input.terms.sponsor !== authKeyHash) {
    throw new Error("terms.sponsor must be the launching wallet's payment key hash");
  }
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay,
  };
  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: { current: campaignSettingsData(input.terms), next: null, nextApply: null },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
    // Propose and apply keep this value, and a pending change doubles the
    // datum: hold enough ADA for current + next terms from the start.
    minUtxoLovelace: 5_000_000n + 500_000n * BigInt(input.terms.pools.length),
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment };
}

/** A launched campaign's Settings: read the terms, propose a change, apply it. */
export class CampaignSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.ref = settingsRefFor(input.deployment, networkConfig(input.network).networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /** The Settings UTxO and its decoded datum. */
  async fetch(): Promise<{ utxo: UTxO; state: CampaignState; datum: SettingsDatum }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(`Settings UTxO not found at ${this.ref.address}. Launch the campaign first.`);
    }
    return { utxo, ...decodeSettings(utxo.output.plutusData!) };
  }

  async read(): Promise<CampaignState> {
    return (await this.fetch()).state;
  }

  /**
   * Propose new terms. They sit on chain as `next` and can be applied no
   * earlier than the returned `applyAfter`.
   */
  async propose(terms: CampaignTerms, now?: number): Promise<{ built: BuiltTx; applyAfter: number }> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: this.input.proposeTtlMs ?? PROPOSE_TTL_MS,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: campaignSettingsData(terms) as Data,
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /** Make the pending terms current. Fails before their `applyAfter`. */
  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
