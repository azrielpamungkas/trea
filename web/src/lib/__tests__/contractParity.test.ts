import crypto from "crypto";
import fs from "fs";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { PERP_PM_RESOLVER_PROGRAM_ID, TREA_ORACLE_PROGRAM_ID } from "../../config";
import { cgFeedIdFromCgId, deriveTreaOraclePriceFeedPda } from "../trea-oracle";

const ROOT_DIR = path.resolve(__dirname, "../../../..");

describe("Contract & Script Parity Guards", () => {
  it("matches MarketRule::LEN in Rust with dataSize filters in oracle/populator scripts", () => {
    const stateRs = fs.readFileSync(
      path.join(ROOT_DIR, "programs/trea-hedge/src/state.rs"),
      "utf8"
    );
    const lenMatch = stateRs.match(/pub const LEN:\s*usize\s*=\s*([^;]+);/);
    expect(lenMatch).not.toBeNull();
    const expr = lenMatch![1].trim();
    const rustMarketRuleLen = expr
      .split("+")
      .map((s) => Number(s.trim()))
      .reduce((a, b) => a + b, 0);

    expect(rustMarketRuleLen).toBe(382);

    const oracleBot = fs.readFileSync(path.join(ROOT_DIR, "scripts/trea-oracle-bot.ts"), "utf8");
    const populator = fs.readFileSync(path.join(ROOT_DIR, "scripts/populate-markets.ts"), "utf8");
    expect(oracleBot).toContain(`dataSize: ${rustMarketRuleLen}`);
    expect(populator).toContain(`dataSize: ${rustMarketRuleLen}`);
  });

  it("keeps trea_hedge Program ID identical across Rust, Anchor.toml, web config, and scripts", () => {
    const libRs = fs.readFileSync(path.join(ROOT_DIR, "programs/trea-hedge/src/lib.rs"), "utf8");
    const anchorToml = fs.readFileSync(path.join(ROOT_DIR, "Anchor.toml"), "utf8");
    const reclaimSvc = fs.readFileSync(path.join(ROOT_DIR, "scripts/reclaim-service.ts"), "utf8");

    const rustId = libRs.match(/declare_id!\("([^"]+)"\)/)?.[1];
    expect(rustId).toBeTruthy();
    expect(PERP_PM_RESOLVER_PROGRAM_ID).toBe(rustId);
    expect(anchorToml).toContain(`trea_hedge = "${rustId}"`);
    expect(reclaimSvc).toContain(rustId!);
  });

  it("derives TreaOracle cgFeedId and PriceFeed PDA with coingecko: prefix", async () => {
    const expectedFeed = crypto.createHash("sha256").update("coingecko:bitcoin").digest();
    const actualFeed = Buffer.from(await cgFeedIdFromCgId("Bitcoin"));
    expect(actualFeed.equals(expectedFeed)).toBe(true);

    const [expectedPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("price_feed"), expectedFeed],
      new PublicKey(TREA_ORACLE_PROGRAM_ID)
    );
    const actualPda = await deriveTreaOraclePriceFeedPda("bitcoin");
    expect(actualPda.equals(expectedPda)).toBe(true);
  });
});
