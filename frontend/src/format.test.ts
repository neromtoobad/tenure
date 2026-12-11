import { describe, expect, it } from "vitest";

import { readAddress } from "./chain";
import { duration, hexToText, parseWhole } from "./format";

const BECH = "addr_test1qzwuc7ndaexpncu9y5dh3cyja448ffzydq66zn4lw2g9syrepdjrkqq90n4t686cparunxgywpjuhyyugqjw6gf4puesunnr05";
const KEY = "9dcc7a6dee4c19e385251b78e092ed6a74a4446835a14ebf72905810";

describe("readAddress", () => {
  it("reads the payment key from a bech32 address", () => {
    expect(readAddress(BECH)).toEqual({ bech32: BECH, keyHash: KEY });
  });
  it("turns a CIP-30 hex address into the same bech32 and key", () => {
    const { bech32 } = readAddress(BECH);
    const hex = readHex(bech32);
    expect(readAddress(hex)).toEqual({ bech32: BECH, keyHash: KEY });
  });
  it("refuses a script address", () => {
    // header 0x70: enterprise address paid to a script
    expect(() => readAddress(`70${"ab".repeat(28)}`)).toThrow(/not paid to a key/);
  });
});

describe("format", () => {
  it("parses whole numbers people type", () => {
    expect(parseWhole("1,000")).toBe(1000n);
    expect(parseWhole("1.5")).toBeNull();
  });
  it("names LP tokens and durations", () => {
    expect(hexToText("4c505f41")).toBe("LP_A");
    expect(duration(90_000)).toBe("1 min 30 s");
    expect(duration(3 * 86_400_000)).toBe("3 d");
  });
});

import { bech32 } from "bech32";
function readHex(addr: string): string {
  return Buffer.from(bech32.fromWords(bech32.decode(addr, 1000).words)).toString("hex");
}
