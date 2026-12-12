import {
  type BuiltTx,
  mint,
  type NativeScript,
  type NetworkInput,
  resolveNativeScriptHash,
  stringToHex,
  TxBuilder,
  type TxWallet,
} from "@meshsdk/core";

import type { ChainIO } from "./contract.js";
import { type CampaignTerms, DAY_MS } from "./terms.js";

// Test tokens for a devnet or testnet run: two "LP" tokens and a reward token,
// minted under an open native policy (`all []`, which any transaction
// satisfies), so anyone trying Tenure on a testnet can mint some. They have no
// value. On a public testnet a campaign can name real DEX LP tokens instead.

export const DEMO_NAMES = {
  lpA: stringToHex("LP_A"),
  lpB: stringToHex("LP_B"),
  reward: stringToHex("REWARD"),
};

export function demoPolicy(): { script: NativeScript; policyId: string } {
  const script: NativeScript = { type: "all", scripts: [] };
  return { script, policyId: resolveNativeScriptHash(script) };
}

/** Mint `lp` of each LP token and `reward` of the reward token to the wallet. */
export async function mintDemoTokens(input: {
  provider: ChainIO;
  network: NetworkInput;
  wallet: TxWallet;
  lp: bigint;
  reward: bigint;
}): Promise<{ built: BuiltTx; policyId: string }> {
  const { script, policyId } = demoPolicy();
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const built = await builder.build(
    [
      mint.native({
        script,
        assets: Object.fromEntries(
          [
            [DEMO_NAMES.lpA, input.lp],
            [DEMO_NAMES.lpB, input.lp],
            [DEMO_NAMES.reward, input.reward],
          ].filter(([, q]) => (q as bigint) > 0n),
        ) as Record<string, bigint>,
      }),
    ],
    { payer: input.wallet },
  );
  return { built, policyId };
}

/**
 * Demo terms: LP_A earns 1 reward unit per LP unit per day, LP_B twice that;
 * a loyalty curve of 1.5x after 5 minutes, 2x after 15 and 3x after a day (so
 * the climb shows in a demo); a 1-minute cliff, 10-minute vesting, joins open
 * 7 days, campaign ends at 14.
 */
export function demoTerms(sponsor: string, policyId: string, now: number): CampaignTerms {
  return {
    sponsor,
    rewardPolicy: policyId,
    rewardName: DEMO_NAMES.reward,
    pools: [
      { policy: policyId, name: DEMO_NAMES.lpA, rate: 1_000_000n },
      { policy: policyId, name: DEMO_NAMES.lpB, rate: 2_000_000n },
    ],
    minAmount: 1_000_000n,
    boosts: [
      { after: 5 * 60_000, bps: 15_000 },
      { after: 15 * 60_000, bps: 20_000 },
      { after: DAY_MS, bps: 30_000 },
    ],
    cliff: 60_000,
    vestDuration: 600_000,
    recoveryGrace: 600_000,
    joinDeadline: now + 7 * DAY_MS,
    end: now + 14 * DAY_MS,
    paused: false,
  };
}
