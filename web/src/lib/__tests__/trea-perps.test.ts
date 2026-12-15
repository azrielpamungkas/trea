import { describe, expect, it } from "vitest";
import { Connection, Ed25519Program, Keypair, PublicKey } from "@solana/web3.js";
import {
  buildClosePerpPositionTx,
  buildCreatePoolTx,
  buildDepositPoolTx,
  buildFillLimitIntentTx,
  buildMintTestUsdcTx,
  buildOpenPerpPositionTx,
  buildPoolOrderBookLadder,
  computeLimitIntentHash,
  computePerpLiquidationPrice,
  computePerpPnlAndEquity,
  derivePerpMarketPda,
  derivePerpPositionPda,
  derivePerpsConfigPda,
  derivePoolsRegistryPda,
  deriveTreaPoolPda,
  TREA_PERPS_PROGRAM_ID,
  TREA_POOLS_PROGRAM_ID,
} from "../trea-perps";
import { TREA_TEST_USDC_MINT } from "../../config";

const FAKE_CONN = {
  getLatestBlockhash: async () => ({
    blockhash: "11111111111111111111111111111111",
    lastValidBlockHeight: 100,
  }),
} as unknown as Connection;

describe("trea-perps & trea-pools UI/client logic", () => {
  it("builds a 12-level pool orderbook ladder anchored to CoinGecko spot and scaled to pool liquidity", () => {
    const book = buildPoolOrderBookLadder({
      spotPriceUsd: 125,
      availableLiquidityUsd: 50_000,
      spreadBps: 10,
      levels: 12,
    });
    expect(book.asks).toHaveLength(12);
    expect(book.bids).toHaveLength(12);
    // Lowest ask is above spot, highest bid is below spot
    const lowestAsk = book.asks[book.asks.length - 1].price;
    const highestBid = book.bids[0].price;
    expect(lowestAsk).toBeGreaterThan(125);
    expect(highestBid).toBeLessThan(125);
    expect(book.spreadUsd).toBeGreaterThan(0);
    // Cumulative ask total grows outward (top/furthest ask > bottom/closest ask)
    expect(book.asks[0].total).toBeGreaterThan(book.asks[book.asks.length - 1].total);
    expect(book.bids[book.bids.length - 1].total).toBeGreaterThan(book.bids[0].total);
    // Total notional on each side matches 50% of available pool liquidity (~$25k)
    const totalBidNotional = book.bids.reduce((acc, row) => acc + row.price * row.size, 0);
    expect(totalBidNotional).toBeGreaterThan(20_000);
    expect(totalBidNotional).toBeLessThan(26_000);
  });

  it("computes liquidation prices matching on-chain trea_perps math", () => {
    const liqLong = computePerpLiquidationPrice({
      entryPriceUsd: 100,
      collateralUsdc: 100,
      sizeUsd: 1000,
      maintMarginBps: 100,
      isLong: true,
    });
    expect(liqLong).toBe(91);

    const liqShort = computePerpLiquidationPrice({
      entryPriceUsd: 100,
      collateralUsdc: 100,
      sizeUsd: 1000,
      maintMarginBps: 100,
      isLong: false,
    });
    expect(liqShort).toBe(109);
  });

  it("computes PnL, borrow/close fees, equity, and ROE% accurately", () => {
    const res = computePerpPnlAndEquity({
      isLong: true,
      collateralUsdc: 100,
      sizeUsd: 1000,
      entryPriceUsd: 100,
      markPriceUsd: 110,
      elapsedSecs: 0,
      borrowRatePerSecE9: 0,
      closeFeeBps: 10,
    });
    expect(res.pnlUsd).toBeCloseTo(100, 6);
    expect(res.feesUsd).toBeCloseTo(1, 6);
    expect(res.equityUsd).toBeCloseTo(199, 6);
    expect(res.roePct).toBeCloseTo(99, 6);

    // Clamps equity at 0 on deep loss
    const wiped = computePerpPnlAndEquity({
      isLong: true,
      collateralUsdc: 100,
      sizeUsd: 1000,
      entryPriceUsd: 100,
      markPriceUsd: 80,
    });
    expect(wiped.equityUsd).toBe(0);
  });

  it("produces deterministic 32-byte Limit Order Intent hashes", async () => {
    const owner = Keypair.generate().publicKey;
    const market = await derivePerpMarketPda("nvidia-xstock");
    const h1 = await computeLimitIntentHash({
      owner,
      market,
      posId: 42,
      isLong: true,
      collateralUsdc: 25,
      leverage: 5,
      limitPriceUsd: 125.5,
      expiryTs: 1_800_000_000,
    });
    const h2 = await computeLimitIntentHash({
      owner,
      market,
      posId: 42,
      isLong: true,
      collateralUsdc: 25,
      leverage: 5,
      limitPriceUsd: 125.5,
      expiryTs: 1_800_000_000,
    });
    expect(h1).toHaveLength(32);
    expect(h1.equals(h2)).toBe(true);
  });

  it("builds valid trea_pools deposit, tUSDC faucet mint, open, close, and limit-intent txs", async () => {
    const owner = Keypair.generate();
    const mint = new PublicKey(TREA_TEST_USDC_MINT);

    const faucetTx = await buildMintTestUsdcTx({
      connection: FAKE_CONN,
      payer: owner.publicKey,
      destinationOwner: owner.publicKey,
      tusdcMint: mint,
      amountUsdc: 1000,
    });
    expect(faucetTx.instructions).toHaveLength(2);
    expect(faucetTx.instructions[1].programId.toBase58()).toBe(TREA_POOLS_PROGRAM_ID);

    const depositTx = await buildDepositPoolTx({
      connection: FAKE_CONN,
      owner: owner.publicKey,
      poolId: 0,
      collateralMint: mint,
      amountUsdc: 500,
    });
    expect(depositTx.instructions[0].programId.toBase58()).toBe(TREA_POOLS_PROGRAM_ID);

    const { tx: openTx, positionPda, marketPda } = await buildOpenPerpPositionTx({
      connection: FAKE_CONN,
      owner: owner.publicKey,
      poolId: 0,
      collateralMint: mint,
      cgId: "nvidia-xstock",
      posId: 123,
      isLong: true,
      collateralUsdc: 10,
      leverage: 5,
      acceptablePriceUsd: 130,
    });
    expect(openTx.instructions).toHaveLength(2);
    expect(openTx.instructions[1].programId.toBase58()).toBe(TREA_PERPS_PROGRAM_ID);
    expect(openTx.instructions[1].keys[1].pubkey.equals(derivePerpsConfigPda())).toBe(true);
    expect(openTx.instructions[1].data).toHaveLength(34);
    expect(positionPda.equals(derivePerpPositionPda(owner.publicKey, marketPda, 123))).toBe(true);

    const closeTx = await buildClosePerpPositionTx({
      connection: FAKE_CONN,
      owner: owner.publicKey,
      poolId: 0,
      collateralMint: mint,
      cgId: "nvidia-xstock",
      positionPda,
      acceptablePriceUsd: 120,
    });
    expect(closeTx.instructions[0].programId.toBase58()).toBe(TREA_PERPS_PROGRAM_ID);
    expect(closeTx.instructions[0].data).toHaveLength(16);

    const { tx: limitTx } = await buildFillLimitIntentTx({
      connection: FAKE_CONN,
      relayer: Keypair.generate().publicKey,
      traderKp: owner,
      poolId: 0,
      collateralMint: mint,
      cgId: "solana",
      posId: 456,
      isLong: true,
      collateralUsdc: 20,
      leverage: 5,
      limitPriceUsd: 60,
      expiryTs: 1_900_000_000,
    });
    expect(limitTx.instructions).toHaveLength(2);
    expect(limitTx.instructions[0].programId.equals(Ed25519Program.programId)).toBe(true);
    expect(limitTx.instructions[1].programId.toBase58()).toBe(TREA_PERPS_PROGRAM_ID);
    // Async relayer flow: trader is non-signer in FillLimitIntent
    expect(limitTx.instructions[1].keys[1].isSigner).toBe(false);
    expect(limitTx.instructions[1].keys[2].pubkey.equals(derivePerpsConfigPda())).toBe(true);

    const { tx: createPoolTx } = await buildCreatePoolTx({
      connection: FAKE_CONN,
      operator: owner.publicKey,
      poolId: 2,
      poolKind: 2,
      collateralMint: mint,
    });
    expect(createPoolTx.instructions[1].keys[1].pubkey.equals(derivePoolsRegistryPda())).toBe(true);
    expect(deriveTreaPoolPda(0)).toBeInstanceOf(PublicKey);
  });
});
