import crypto from "crypto";
import {
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from "../web/node_modules/@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  RECLAIM_ORG_ID,
  TREA_HEDGE_PROGRAM_ID,
  verifyWithReclaim,
} from "../scripts/reclaim-service";
import {
  buildCreateEventMarketTx,
  buildResolveWithZkTlsTx,
  deriveMarketRulePda,
  deriveResolverAuthorityPda,
} from "../web/src/lib/trea-hedge";
import {
  PERP_PM_RESOLVER_PROGRAM_ID,
  PM_AMM_PROGRAM_ID,
  RECLAIM_ORG_ID as WEB_RECLAIM_ORG_ID,
} from "../web/src/config";

describe("Reclaim Protocol zkTLS MVP integration", () => {
  it("uses the expected orgId and trea_hedge programId across server and web", () => {
    expect(RECLAIM_ORG_ID).toBe("1c327249-574c-43f6-ba52-b60045c18957");
    expect(WEB_RECLAIM_ORG_ID).toBe("1c327249-574c-43f6-ba52-b60045c18957");
    expect(TREA_HEDGE_PROGRAM_ID).toBe("2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa");
    expect(PERP_PM_RESOLVER_PROGRAM_ID).toBe("2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa");
  });

  it("generates a Reclaim on-chain proof bound to conditionHash and builds resolve_with_zktls tx", async () => {
    const sourceUrl = "https://www.federalreserve.gov/newsevents/pressreleases.htm";
    const conditionText = "Fed cuts rates >= 25bps in Dec?";
    const expectedHash = crypto
      .createHash("sha256")
      .update(`${sourceUrl}|${conditionText}`)
      .digest("hex");

    const proof = await verifyWithReclaim({
      sourceUrl,
      conditionHashHex: expectedHash,
      mode: "mock",
    });

    expect(proof.ok).toBe(true);
    expect(proof.orgId).toBe("1c327249-574c-43f6-ba52-b60045c18957");
    expect(proof.programId).toBe("2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa");
    expect(proof.claimInfoHashHex).toBe(expectedHash);

    const claimInfoHash = Buffer.from(proof.claimInfoHashHex, "hex");
    const proofSignature = Buffer.from(proof.proofSignatureHex, "hex");
    const proofPayload = Buffer.from(proof.proofPayloadBase64, "base64");

    expect(claimInfoHash.length).toBe(32);
    expect(proofSignature.length).toBe(64);
    expect(proofSignature.some((b) => b !== 0)).toBe(true);
    expect(proofPayload.length).toBeGreaterThan(0);

    const fakeConnection = {
      getLatestBlockhash: async () => ({
        blockhash: "11111111111111111111111111111111",
        lastValidBlockHeight: 1,
      }),
    } as unknown as Connection;

    const payer = Keypair.generate().publicKey;
    const witness = Keypair.generate().publicKey;
    const pmMarket = Keypair.generate().publicKey;
    const { tx, marketRulePda } = await buildResolveWithZkTlsTx({
      connection: fakeConnection,
      payer,
      witnessPublicKey: witness,
      pmMarket,
      claimInfoHash,
      proofSignature,
      proofPayload,
      conditionMatched: true,
    });

    expect(marketRulePda.equals(deriveMarketRulePda(pmMarket))).toBe(true);
    expect(tx.instructions).toHaveLength(2);

    const edIx = tx.instructions[0];
    expect(edIx.programId.equals(Ed25519Program.programId)).toBe(true);
    expect(edIx.keys).toHaveLength(0);
    expect(edIx.data[0]).toBe(1);

    const ix = tx.instructions[1];
    expect(ix.programId.toBase58()).toBe(PERP_PM_RESOLVER_PROGRAM_ID);
    expect(ix.keys[0].pubkey.equals(marketRulePda)).toBe(true);
    expect(ix.keys[1].pubkey.equals(deriveResolverAuthorityPda(pmMarket))).toBe(true);
    expect(ix.keys[2].pubkey.equals(pmMarket)).toBe(true);
    expect(ix.keys[4].pubkey.equals(new PublicKey(PM_AMM_PROGRAM_ID))).toBe(true);
    expect(ix.keys[5].pubkey.equals(SYSVAR_INSTRUCTIONS_PUBKEY)).toBe(true);

    const expectedDisc = crypto
      .createHash("sha256")
      .update("global:resolve_with_zktls")
      .digest()
      .subarray(0, 8);
    expect(Buffer.from(ix.data.subarray(0, 8)).equals(expectedDisc)).toBe(true);
    expect(Buffer.from(ix.data.subarray(8, 40)).equals(claimInfoHash)).toBe(true);
    expect(Buffer.from(ix.data.subarray(40, 104)).equals(proofSignature)).toBe(true);
    expect(ix.data.readUInt32LE(104)).toBe(proofPayload.length);
    expect(ix.data[ix.data.length - 1]).toBe(1);
  });

  it("binds Federal Reserve FOMC statement URL + simple-text regex into create_event_market and resolve_with_zktls", async () => {
    const sourceUrl = "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm";
    const question = "Fed maintains target range at 3-3/4 to 4%?";
    const simpleKeyword = "maintain the target range";
    const escaped = simpleKeyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const compiledRegex = `(?<match>${escaped})`;
    const conditionText = `${question}|regex:${compiledRegex}`;
    const expectedHash = crypto
      .createHash("sha256")
      .update(`${sourceUrl}|${conditionText}`)
      .digest();

    const fakeConnection = {
      getLatestBlockhash: async () => ({
        blockhash: "11111111111111111111111111111111",
        lastValidBlockHeight: 1,
      }),
    } as unknown as Connection;

    const payer = Keypair.generate().publicKey;
    const collateralMint = Keypair.generate().publicKey;
    const created = await buildCreateEventMarketTx({
      connection: fakeConnection,
      payer,
      collateralMint,
      marketId: 987654,
      expiry: Math.floor(Date.now() / 1000) + 7200,
      name: question.slice(0, 64),
      initialPriceBps: 5000,
      sourceUrl,
      conditionText,
      eventYesOnMatch: true,
      initialLiquidityUsdc: 100,
    });

    const createIx = created.tx.instructions[0];
    expect(createIx.programId.toBase58()).toBe(PERP_PM_RESOLVER_PROGRAM_ID);
    expect(createIx.data.includes(expectedHash)).toBe(true);

    const proof = await verifyWithReclaim({
      sourceUrl,
      conditionHashHex: expectedHash.toString("hex"),
      regexPattern: compiledRegex,
      mode: "mock",
    });
    expect(proof.ok).toBe(true);
    expect(proof.claimInfoHashHex).toBe(expectedHash.toString("hex"));
  });
});
