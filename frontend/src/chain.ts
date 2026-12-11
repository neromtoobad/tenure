import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  type TxWallet,
  YaciProvider,
} from "@meshsdk/core";
import { bech32 } from "bech32";
import {
  CampaignSettings,
  type SettingsDeployment,
  TenureContract,
} from "tenure-off-chain";

// How the app reaches the chain: through the dev server's /chain gateway (see
// vite.config.ts), which forwards to the local devnet or to Demeter as the
// shared ../.env says. The browser never holds an API key.

export type AppConfig = {
  network: string;
  devnet: boolean;
  faucet: boolean;
  campaign: Deployment | null;
};

/** A campaign as deployed: its Settings instance and Tenure's fee key (public data). */
export type Deployment = SettingsDeployment & { feeKey: string; sponsorAddress?: string };

export type Chain = {
  config: AppConfig;
  provider: BlockfrostProvider | YaciProvider;
  network: NetworkInput;
  networkId: 0 | 1;
};

export async function connectChain(): Promise<Chain> {
  const res = await fetch("/config.json");
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? "The dev server has no chain configured");
  const config = body as AppConfig;
  const base = `${location.origin}/chain`;
  const provider = config.devnet
    ? new YaciProvider(`${base}/`, config.faucet ? `${location.origin}/devnet-admin` : undefined)
    : new BlockfrostProvider(base);
  const networkId = config.network === "mainnet" ? 1 : 0;
  const network = config.devnet ? await devnetNetwork(provider) : (config.network as NetworkInput);
  return { config, provider, network, networkId };
}

/** A devnet's slot clock, from its latest block (1 s slots unless it says otherwise). */
async function devnetNetwork(provider: BlockfrostProvider | YaciProvider): Promise<NetworkInput> {
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const g = await provider.get("genesis");
    if (Number(g?.slot_length) > 0) slotLengthMs = Number(g.slot_length) * 1000;
    if (Number(g?.epoch_length) > 0) epochLength = Number(g.epoch_length);
    if (Number.isSafeInteger(g?.network_magic)) magic = g.network_magic;
  } catch {
    // Yaci Store has no genesis endpoint
  }
  const block = await provider.get("blocks/latest");
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: Number(block.time) * 1000 - Number(block.slot) * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export function campaignFor(chain: Chain, deployment: Deployment, wallet: TxWallet) {
  const settings = new CampaignSettings({ provider: chain.provider, wallet, network: chain.network, deployment });
  const contract = new TenureContract({
    provider: chain.provider,
    network: chain.network,
    wallet,
    settings: settings.ref,
    feeKey: deployment.feeKey,
    sponsorAddress: deployment.sponsorAddress,
  });
  return { settings, contract };
}

// ------------------------------------------------------------------ wallets

export type ConnectedWallet = {
  kind: "cip30" | "devnet";
  name: string;
  icon?: string;
  api: TxWallet;
  address: string;
  keyHash: string;
};

export type InstalledWallet = { id: string; name: string; icon: string };

type Cip30Entry = { name: string; icon: string; apiVersion?: string; enable(): Promise<unknown> };

export function installedWallets(): InstalledWallet[] {
  const c = (window as unknown as { cardano?: Record<string, Cip30Entry> }).cardano ?? {};
  return Object.entries(c)
    .filter(([, w]) => w && typeof w.enable === "function" && typeof w.name === "string")
    .map(([id, w]) => ({ id, name: w.name, icon: w.icon }));
}

const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

/** Bech32 and payment key hash of an address given in hex (as CIP-30 wallets give it) or bech32. */
export function readAddress(address: string): { bech32: string; keyHash: string } {
  let bytes: Uint8Array;
  let text = address;
  if (/^[0-9a-f]+$/i.test(address)) {
    bytes = hexToBytes(address);
    const prefix = (bytes[0] & 0x0f) === 1 ? "addr" : "addr_test";
    text = bech32.encode(prefix, bech32.toWords(bytes), 1000);
  } else {
    bytes = Uint8Array.from(bech32.fromWords(bech32.decode(address, 1000).words));
  }
  const type = bytes[0] >> 4;
  if (type > 7 || type % 2 === 1) throw new Error("This address is not paid to a key");
  const keyHash = Array.from(bytes.slice(1, 29), (b) => b.toString(16).padStart(2, "0")).join("");
  return { bech32: text, keyHash };
}

export async function connectCip30(chain: Chain, id: string): Promise<ConnectedWallet> {
  const entry = (window as unknown as { cardano: Record<string, Cip30Entry> }).cardano[id];
  const api = (await entry.enable()) as TxWallet & { getNetworkId(): Promise<number>; getChangeAddress(): Promise<string> };
  const net = await api.getNetworkId();
  if (net !== chain.networkId) {
    throw new Error(`Your wallet is on ${net === 1 ? "mainnet" : "a test network"}; switch it to ${chain.config.network}.`);
  }
  const { bech32: address, keyHash } = readAddress(await api.getChangeAddress());
  return { kind: "cip30", name: entry.name, icon: entry.icon, api, address, keyHash };
}

const DEV_KEY = "tenure.devnet.mnemonic";

/** A throwaway wallet kept in this browser, for a local devnet only. */
export async function connectDevnetWallet(chain: Chain): Promise<ConnectedWallet> {
  let words = localStorage.getItem(DEV_KEY)?.split(" ");
  if (!words) {
    words = MeshWallet.brew() as string[];
    localStorage.setItem(DEV_KEY, words.join(" "));
  }
  const wallet = new MeshWallet({
    networkId: chain.networkId,
    fetcher: chain.provider,
    submitter: chain.provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const { bech32: address, keyHash } = readAddress(await wallet.getChangeAddress());
  return { kind: "devnet", name: "Devnet test wallet", api: wallet, address, keyHash };
}

export async function devnetTopup(chain: Chain, address: string, ada: string): Promise<void> {
  if (!(chain.provider instanceof YaciProvider)) throw new Error("The faucet is only on a local devnet");
  await chain.provider.addressTopup(address, ada);
}

// ------------------------------------------------------------- confirmation

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until a built transaction has landed and the indexer shows its inputs as
 * spent, so the next transaction built from the same wallet cannot pick them
 * again. Some devnet indexers file a transaction under another hash, so spent
 * inputs alone count; a found hash counts alone only after 30 s more.
 */
export async function waitForBuilt(
  chain: Chain,
  built: { txHash: string; inputs: readonly { txHash: string; outputIndex: number; address: string }[] },
  timeoutMs = 300_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const spent = async () => {
    for (const i of built.inputs) {
      const at = await chain.provider.fetchAddressUTxOs(i.address);
      if (at.some((u) => u.input.txHash === i.txHash && u.input.outputIndex === i.outputIndex)) return false;
    }
    return true;
  };
  let foundAt = 0;
  while (Date.now() < deadline) {
    if (await spent().catch(() => false)) return;
    if (!foundAt && (await chain.provider.fetchUTxOs(built.txHash).then((u) => u.length > 0, () => false))) foundAt = Date.now();
    if (foundAt && Date.now() - foundAt > 30_000) return;
    await wait(2000);
  }
  throw new Error(`Transaction ${built.txHash.slice(0, 10)}… was not confirmed in time`);
}

export function explorerTx(chain: Chain, hash: string): string | null {
  if (chain.config.devnet) return null;
  const host = chain.config.network === "mainnet" ? "cexplorer.io" : `${chain.config.network}.cexplorer.io`;
  return `https://${host}/tx/${hash}`;
}

export function explorerAddress(chain: Chain, address: string): string | null {
  if (chain.config.devnet) return null;
  const host = chain.config.network === "mainnet" ? "cexplorer.io" : `${chain.config.network}.cexplorer.io`;
  return `https://${host}/address/${address}`;
}
