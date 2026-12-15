import { describe, expect, it } from "vitest";
import type { Connection } from "@solana/web3.js";
import { assertProgramsExecutable, describeUnexecutablePrograms } from "./programGuards";

const PM_AMM = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const HEDGE = "2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa";

function connectionWith(accounts: Record<string, { executable: boolean } | null>) {
  return {
    getAccountInfo: async (pubkey: { toBase58: () => string }) => {
      const entry = accounts[pubkey.toBase58()];
      return entry ? { ...entry, data: Buffer.alloc(0) } : null;
    },
  } as unknown as Connection;
}

describe("describeUnexecutablePrograms", () => {
  it("returns null when every program is executable", async () => {
    const connection = connectionWith({ [PM_AMM]: { executable: true }, [HEDGE]: { executable: true } });
    expect(await describeUnexecutablePrograms(connection, [PM_AMM, HEDGE])).toBeNull();
  });

  it("names the program that is missing on this cluster", async () => {
    const connection = connectionWith({ [PM_AMM]: { executable: true } });
    const reason = await describeUnexecutablePrograms(connection, [PM_AMM, HEDGE]);
    expect(reason).toContain(HEDGE);
    expect(reason).toContain("not deployed on this cluster");
  });

  it("flags an account that exists but is not executable", async () => {
    const connection = connectionWith({ [PM_AMM]: { executable: false } });
    const reason = await describeUnexecutablePrograms(connection, [PM_AMM]);
    expect(reason).toContain("not an executable program");
  });

  it("checks each id once", async () => {
    let calls = 0;
    const connection = {
      getAccountInfo: async () => {
        calls += 1;
        return { executable: true, data: Buffer.alloc(0) };
      },
    } as unknown as Connection;
    await describeUnexecutablePrograms(connection, [PM_AMM, PM_AMM, PM_AMM]);
    expect(calls).toBe(1);
  });

  it("treats an RPC rejection as unusable rather than throwing", async () => {
    const connection = {
      getAccountInfo: async () => {
        throw new Error("rpc down");
      },
    } as unknown as Connection;
    expect(await describeUnexecutablePrograms(connection, [PM_AMM])).toContain("not deployed");
  });
});

describe("assertProgramsExecutable", () => {
  it("resolves silently when all programs are usable", async () => {
    const connection = connectionWith({ [PM_AMM]: { executable: true } });
    await expect(assertProgramsExecutable(connection, [PM_AMM])).resolves.toBeUndefined();
  });

  it("throws with the context of the action being attempted", async () => {
    const connection = connectionWith({});
    await expect(
      assertProgramsExecutable(connection, [HEDGE], "creating a prediction market")
    ).rejects.toThrow(/creating a prediction market/);
  });
});
