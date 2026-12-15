import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import {
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMint,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";

const DEVNET_RPC = "https://api.devnet.solana.com";
const TREA_ORACLE_PROGRAM_ID = new PublicKey("Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL");
const TREA_POOLS_PROGRAM_ID = new PublicKey("Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es");
const TREA_PERPS_PROGRAM_ID = new PublicKey("8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW");
const TREA_ORACLE_DOMAIN = Buffer.from("TREA_ORACLE_V1");

function loadKeypair(filePath: string): Keypair {
  const resolved = filePath.startsWith("~/") ? path.join(os.homedir(), filePath.slice(2)) : filePath;
  const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function disc(name: string): Buffer {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function cgFeedId(cgId: string): Buffer {
  return crypto.createHash("sha256").update(cgId).digest();
}

function u64Le(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  return b;
}

function signEd25519(msgHash: Buffer, kp: Keypair): Uint8Array {
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const seed = Buffer.from(kp.secretKey.subarray(0, 32));
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
  return new Uint8Array(crypto.sign(null, msgHash, privKey));
}

async function getChainNow(conn: Connection): Promise<number> {
  const slot = await conn.getSlot("confirmed");
  const bt = await conn.getBlockTime(slot);
  return bt ?? Math.floor(Date.now() / 1000);
}

async function main() {
  const conn = new Connection(DEVNET_RPC, "confirmed");
  const signer = loadKeypair(process.env.TREA_ORACLE_KEYPAIR || "~/.config/solana/id.json");
  console.log("Signer:", signer.publicKey.toBase58());

  const [faucetAuth] = PublicKey.findProgramAddressSync([Buffer.from("tusdc_faucet")], TREA_POOLS_PROGRAM_ID);

  // 1. Create or reuse tUSDC mint (authority = faucetAuth PDA on trea_pools)
  const tusdcKeypairPath = path.resolve("target/deploy/tusdc-mint-keypair.json");
  let tusdcMint: PublicKey;
  if (fs.existsSync(tusdcKeypairPath)) {
    const mkp = loadKeypair(tusdcKeypairPath);
    tusdcMint = mkp.publicKey;
    const info = await conn.getAccountInfo(tusdcMint, "confirmed");
    if (!info) {
      tusdcMint = await createMint(conn, signer, faucetAuth, null, 6, mkp);
    }
  } else {
    const mkp = Keypair.generate();
    fs.writeFileSync(tusdcKeypairPath, JSON.stringify(Array.from(mkp.secretKey)));
    tusdcMint = await createMint(conn, signer, faucetAuth, null, 6, mkp);
  }
  console.log("tUSDC Mint:", tusdcMint.toBase58());

  // 2. Mint 100,000 tUSDC via permissionless trea_pools::mint_test_usdc
  const signerAta = getAssociatedTokenAddressSync(tusdcMint, signer.publicKey);
  const mintAmt = 100_000_000_000n; // 100,000 tUSDC
  const mintData = Buffer.alloc(16);
  disc("mint_test_usdc").copy(mintData, 0);
  mintData.writeBigUInt64LE(mintAmt, 8);
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(signer.publicKey, signerAta, signer.publicKey, tusdcMint),
      new TransactionInstruction({
        programId: TREA_POOLS_PROGRAM_ID,
        keys: [
          { pubkey: signer.publicKey, isSigner: true, isWritable: false },
          { pubkey: tusdcMint, isSigner: false, isWritable: true },
          { pubkey: signerAta, isSigner: false, isWritable: true },
          { pubkey: faucetAuth, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: mintData,
      })
    ),
    [signer],
    { commitment: "confirmed" }
  );
  console.log("Minted 100,000 tUSDC to signer ATA:", signerAta.toBase58());

  // 3. Create TreaPool #0 (PerpBackstop) if missing & deposit 50,000 tUSDC
  const poolId = 0;
  const [poolPda] = PublicKey.findProgramAddressSync([Buffer.from("trea_pool"), u64Le(poolId)], TREA_POOLS_PROGRAM_ID);
  const [vaultSigner] = PublicKey.findProgramAddressSync([Buffer.from("vault_signer"), poolPda.toBuffer()], TREA_POOLS_PROGRAM_ID);
  const usdcVault = getAssociatedTokenAddressSync(tusdcMint, vaultSigner, true);
  const poolInfo = await conn.getAccountInfo(poolPda, "confirmed");
  if (!poolInfo) {
    const createPoolData = Buffer.alloc(8 + 8 + 1 + 2);
    disc("create_pool").copy(createPoolData, 0);
    createPoolData.writeBigUInt64LE(BigInt(poolId), 8);
    createPoolData[16] = 0; // POOL_KIND_PERP_BACKSTOP
    createPoolData.writeUInt16LE(1000, 17); // 10% operator fee
    await sendAndConfirmTransaction(
      conn,
      new Transaction().add(
        createAssociatedTokenAccountIdempotentInstruction(signer.publicKey, usdcVault, vaultSigner, tusdcMint),
        new TransactionInstruction({
          programId: TREA_POOLS_PROGRAM_ID,
          keys: [
            { pubkey: signer.publicKey, isSigner: true, isWritable: true },
            { pubkey: poolPda, isSigner: false, isWritable: true },
            { pubkey: vaultSigner, isSigner: false, isWritable: false },
            { pubkey: tusdcMint, isSigner: false, isWritable: false },
            { pubkey: usdcVault, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: createPoolData,
        })
      ),
      [signer],
      { commitment: "confirmed" }
    );
    console.log("Created TreaPool #0:", poolPda.toBase58());
  }

  const [depositorPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool_depositor"), poolPda.toBuffer(), signer.publicKey.toBuffer()],
    TREA_POOLS_PROGRAM_ID
  );
  const depData = Buffer.alloc(16);
  disc("deposit_pool").copy(depData, 0);
  depData.writeBigUInt64LE(50_000_000_000n, 8); // 50,000 tUSDC
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      new TransactionInstruction({
        programId: TREA_POOLS_PROGRAM_ID,
        keys: [
          { pubkey: signer.publicKey, isSigner: true, isWritable: true },
          { pubkey: poolPda, isSigner: false, isWritable: true },
          { pubkey: vaultSigner, isSigner: false, isWritable: false },
          { pubkey: depositorPda, isSigner: false, isWritable: true },
          { pubkey: signerAta, isSigner: false, isWritable: true },
          { pubkey: usdcVault, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: depData,
      })
    ),
    [signer],
    { commitment: "confirmed" }
  );
  console.log("Deposited 50,000 tUSDC into TreaPool #0");

  // 4. Initialize PerpMarkets for core Crypto & xStocks
  const markets = ["solana", "bitcoin", "ethereum", "nvidia-xstock", "tesla-xstock", "apple-xstock", "alphabet-xstock"];
  for (const cgId of markets) {
    const feed = cgFeedId(cgId);
    const [mktPda] = PublicKey.findProgramAddressSync([Buffer.from("perp_market"), feed], TREA_PERPS_PROGRAM_ID);
    const exists = await conn.getAccountInfo(mktPda, "confirmed");
    if (exists) continue;
    const data = Buffer.alloc(8 + 32 + 1 + 2 + 2 + 2 + 8);
    let o = 0;
    disc("create_perp_market").copy(data, o); o += 8;
    feed.copy(data, o); o += 32;
    data[o++] = 20; // max_leverage = 20x
    data.writeUInt16LE(100, o); o += 2; // 1% maint margin
    data.writeUInt16LE(10, o); o += 2; // 0.1% fee
    data.writeUInt16LE(5, o); o += 2; // 0.05% spread
    data.writeBigUInt64LE(100n, o); // tiny borrow rate
    await sendAndConfirmTransaction(
      conn,
      new Transaction().add(
        new TransactionInstruction({
          programId: TREA_PERPS_PROGRAM_ID,
          keys: [
            { pubkey: signer.publicKey, isSigner: true, isWritable: true },
            { pubkey: mktPda, isSigner: false, isWritable: true },
            { pubkey: tusdcMint, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data,
        })
      ),
      [signer],
      { commitment: "confirmed" }
    );
    console.log("Created PerpMarket:", cgId, mktPda.toBase58());
  }

  // 5. E2E Test: post fresh CoinGecko SOL price -> open_position (5x Long 10 tUSDC) -> close_position
  const solFeed = cgFeedId("solana");
  const [solMarket] = PublicKey.findProgramAddressSync([Buffer.from("perp_market"), solFeed], TREA_PERPS_PROGRAM_ID);
  const [oracleCfg] = PublicKey.findProgramAddressSync([Buffer.from("trea_oracle_config")], TREA_ORACLE_PROGRAM_ID);
  const [solPriceFeed] = PublicKey.findProgramAddressSync([Buffer.from("price_feed"), solFeed], TREA_ORACLE_PROGRAM_ID);

  const now = await getChainNow(conn);
  const priceE8 = BigInt(Math.round(57.5 * 1e8));
  const msgHash = crypto
    .createHash("sha256")
    .update(Buffer.concat([TREA_ORACLE_DOMAIN, solFeed, u64Le(priceE8), u64Le(now)]))
    .digest();
  const sigBytes = signEd25519(msgHash, signer);
  const postData = Buffer.alloc(8 + 32 + 8 + 8 + 64);
  let po = 0;
  disc("post_coingecko_price").copy(postData, po); po += 8;
  solFeed.copy(postData, po); po += 32;
  postData.writeBigInt64LE(priceE8, po); po += 8;
  postData.writeBigInt64LE(BigInt(now), po); po += 8;
  Buffer.from(sigBytes).copy(postData, po);

  const posId = Math.floor(Date.now() / 1000);
  const [posPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("perp_pos"), signer.publicKey.toBuffer(), solMarket.toBuffer(), u64Le(posId)],
    TREA_PERPS_PROGRAM_ID
  );
  const [perpsPoolAuth] = PublicKey.findProgramAddressSync([Buffer.from("perps_pool_auth")], TREA_PERPS_PROGRAM_ID);

  const openData = Buffer.alloc(8 + 8 + 1 + 8 + 1);
  let oo = 0;
  disc("open_position").copy(openData, oo); oo += 8;
  openData.writeBigUInt64LE(BigInt(posId), oo); oo += 8;
  openData[oo++] = 1; // Long
  openData.writeBigUInt64LE(10_000_000n, oo); oo += 8; // 10 tUSDC
  openData[oo] = 5; // 5x

  const openSig = await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: signer.publicKey.toBytes(),
        message: msgHash,
        signature: sigBytes,
      }),
      new TransactionInstruction({
        programId: TREA_ORACLE_PROGRAM_ID,
        keys: [
          { pubkey: signer.publicKey, isSigner: true, isWritable: true },
          { pubkey: oracleCfg, isSigner: false, isWritable: false },
          { pubkey: solPriceFeed, isSigner: false, isWritable: true },
          { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: postData,
      }),
      new TransactionInstruction({
        programId: TREA_PERPS_PROGRAM_ID,
        keys: [
          { pubkey: signer.publicKey, isSigner: true, isWritable: true },
          { pubkey: solMarket, isSigner: false, isWritable: true },
          { pubkey: posPda, isSigner: false, isWritable: true },
          { pubkey: solPriceFeed, isSigner: false, isWritable: false },
          { pubkey: poolPda, isSigner: false, isWritable: true },
          { pubkey: usdcVault, isSigner: false, isWritable: true },
          { pubkey: signerAta, isSigner: false, isWritable: true },
          { pubkey: perpsPoolAuth, isSigner: false, isWritable: false },
          { pubkey: TREA_POOLS_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: openData,
      })
    ),
    [signer],
    { commitment: "confirmed" }
  );
  console.log("E2E Open Position TX:", `https://explorer.solana.com/tx/${openSig}?cluster=devnet`);

  const closeSig = await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      new TransactionInstruction({
        programId: TREA_PERPS_PROGRAM_ID,
        keys: [
          { pubkey: signer.publicKey, isSigner: true, isWritable: false },
          { pubkey: solMarket, isSigner: false, isWritable: true },
          { pubkey: posPda, isSigner: false, isWritable: true },
          { pubkey: solPriceFeed, isSigner: false, isWritable: false },
          { pubkey: poolPda, isSigner: false, isWritable: true },
          { pubkey: vaultSigner, isSigner: false, isWritable: false },
          { pubkey: usdcVault, isSigner: false, isWritable: true },
          { pubkey: signerAta, isSigner: false, isWritable: true },
          { pubkey: perpsPoolAuth, isSigner: false, isWritable: false },
          { pubkey: TREA_POOLS_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: disc("close_position"),
      })
    ),
    [signer],
    { commitment: "confirmed" }
  );
  console.log("E2E Close Position TX:", `https://explorer.solana.com/tx/${closeSig}?cluster=devnet`);
  console.log("ALL DEVNET E2E PERPS + POOLS + TUSDC FAUCET CHECKS PASSED!");
}

main().catch((err) => {
  console.error("E2E failed:", err);
  process.exit(1);
});
