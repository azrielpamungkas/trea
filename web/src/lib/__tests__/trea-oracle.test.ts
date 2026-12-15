import { describe, expect, it } from "vitest";
import {
  decodeOutcomeFeedAccount,
  deriveTreaOracleOutcomeFeedPda,
  TRACKED_EVENT_FEEDS,
} from "../trea-oracle";

describe("TreaOracle OutcomeFeed decoder and PDA derivation", () => {
  it("decodes a valid 86-byte OutcomeFeed account layout", () => {
    const buf = new Uint8Array(86);
    const view = new DataView(buf.buffer);
    // feed_id[0..32]
    buf[8] = 0xab;
    buf[39] = 0xcd;
    // winning_index = 1 (YES), num_outcomes = 2
    view.setUint16(40, 1, true);
    view.setUint16(42, 2, true);
    // publish_time = 1765700000
    view.setBigInt64(76, 1765700000n, true);

    const decoded = decodeOutcomeFeedAccount(buf);
    expect(decoded).not.toBeNull();
    expect(decoded?.winningIndex).toBe(1);
    expect(decoded?.numOutcomes).toBe(2);
    expect(decoded?.publishTime).toBe(1765700000);
    expect(decoded?.feedIdHex.startsWith("ab")).toBe(true);
    expect(decoded?.feedIdHex.endsWith("cd")).toBe(true);
  });

  it("rejects undersized or invalid OutcomeFeed buffers", () => {
    expect(decodeOutcomeFeedAccount(new Uint8Array(85))).toBeNull();

    const badOutcomes = new Uint8Array(86);
    const view = new DataView(badOutcomes.buffer);
    view.setUint16(40, 2, true);
    view.setUint16(42, 2, true);
    expect(decodeOutcomeFeedAccount(badOutcomes)).toBeNull();
  });

  it("derives deterministic OutcomeFeed PDAs for all 10 curated CoinGecko events", async () => {
    expect(TRACKED_EVENT_FEEDS).toHaveLength(10);
    const pdas = await Promise.all(
      TRACKED_EVENT_FEEDS.map((e) => deriveTreaOracleOutcomeFeedPda(e.cgId))
    );
    const unique = new Set(pdas.map((p) => p.toBase58()));
    expect(unique.size).toBe(10);
  });
});
