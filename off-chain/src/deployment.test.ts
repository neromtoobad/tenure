// The preprod deployment, rebuilt from source. Every script address and
// policy ID in the README's "Deployed on preprod" table must come out of a
// fresh build of these validators with the recorded campaign parameters
// (frontend/campaigns/preprod.json). If a validator changes, this fails until
// the README and the deployment are brought back in step.
import { readFileSync } from "node:fs";
import { MeshWallet } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint, TenureContract } from "./contract.js";
import { demoPolicy } from "./demo.js";
import { settingsRefFor, type SettingsDeployment } from "./settings.js";

const deployment = JSON.parse(
  readFileSync(new URL("../../frontend/campaigns/preprod.json", import.meta.url), "utf-8"),
) as SettingsDeployment & { feeKey: string; sponsorAddress: string };
const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf-8");

describe("preprod deployment", () => {
  (hasBundledBlueprint() ? it : it.skip)("matches the README, rebuilt from source", () => {
    const settings = settingsRefFor(deployment, 0);
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    const tenure = new TenureContract({
      provider: {} as never,
      network: "preprod",
      wallet,
      settings,
      feeKey: deployment.feeKey,
    });
    const derived = {
      "position validator": tenure.positionAddress,
      "position token policy": tenure.positionPolicy,
      "pot validator": tenure.potAddress,
      "linear vesting validator": tenure.vestingAddress,
      "settings validator": settings.address,
      "settings token policy": settings.policyId,
      "demo token policy": demoPolicy().policyId,
    };
    for (const [name, value] of Object.entries(derived)) {
      expect(readme.includes(`\`${value}\``), `${name} ${value} is in the README`).toBe(true);
    }
  });
});
