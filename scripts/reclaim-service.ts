import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  ReclaimClient,
  transformForOnchain,
  type Proof,
} from "@reclaimprotocol/zk-fetch";

export const RECLAIM_ORG_ID = "1c327249-574c-43f6-ba52-b60045c18957";
export const TREA_HEDGE_PROGRAM_ID = "2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa";
export const DEFAULT_WITNESS_ADDRESS = "0x244897572368eadf65bfbc5aec98d8e5443a9072";

export interface ReclaimVerifyRequest {
  sourceUrl: string;
  conditionHashHex?: string;
  conditionText?: string;
  mode?: "live" | "mock";
  regexPattern?: string;
  rootDir?: string;
}

export interface ReclaimVerifyResponse {
  ok: true;
  mode: "live" | "mock";
  orgId: string;
  programId: string;
  sourceUrl: string;
  provider: string;
  witnessAddress: string;
  timestampS: number;
  epoch: number;
  extractedParameterValues: Record<string, string>;
  claimInfoHashHex: string;
  proofSignatureHex: string;
  proofPayloadBase64: string;
}

export function loadReclaimCredentials(rootDir = process.cwd()): {
  orgToken?: string;
  appId?: string;
  appSecret?: string;
  liveConfigured: boolean;
} {
  const envMap: Record<string, string> = {};
  const envPath = path.resolve(rootDir, ".env");
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      envMap[key] = val;
    }
  }

  const orgToken = process.env.RECLAIM_ORG_TOKEN || envMap.RECLAIM_ORG_TOKEN || undefined;
  const appId = process.env.RECLAIM_APP_ID || envMap.RECLAIM_APP_ID || undefined;
  const appSecret = process.env.RECLAIM_APP_SECRET || envMap.RECLAIM_APP_SECRET || undefined;
  const liveConfigured = Boolean(orgToken || (appId && appSecret));
  const envZktlsMode = (process.env.ZKTLS_MODE || envMap.ZKTLS_MODE || "").trim().toLowerCase();
  const defaultMode: "live" | "mock" = envZktlsMode === "live" && liveConfigured ? "live" : "mock";

  return {
    orgToken,
    appId,
    appSecret,
    liveConfigured,
    defaultMode,
  };
}

export function normalizeConditionHashHex(params: {
  conditionHashHex?: string;
  sourceUrl: string;
  conditionText?: string;
}): string {
  const cleaned = (params.conditionHashHex || "").replace(/^0x/i, "").trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(cleaned)) {
    return cleaned;
  }
  const input = `${params.sourceUrl}|${params.conditionText || params.sourceUrl}`;
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function buildMirrorProof(params: {
  sourceUrl: string;
  conditionHashHex: string;
  extractedParameterValues?: Record<string, string>;
}): Proof {
  const extracted = params.extractedParameterValues ?? {
    status: "verified",
    orgId: RECLAIM_ORG_ID,
  };
  const parameters = JSON.stringify({
    url: params.sourceUrl,
    method: "GET",
    responseMatches: [{ type: "regex", value: "(?<status>.*)" }],
  });
  const context = JSON.stringify({
    contextAddress: "0x0000000000000000000000000000000000000000",
    contextMessage: `trea-hedge:${RECLAIM_ORG_ID}`,
    extractedParameters: extracted,
  });
  const identifier = `0x${params.conditionHashHex}`;
  return {
    identifier,
    claimData: {
      provider: "http",
      parameters,
      owner: "0x1111111111111111111111111111111111111111",
      timestampS: Math.floor(Date.now() / 1000),
      context,
      identifier,
      epoch: 1,
    },
    signatures: [`0x${crypto.createHash("sha512").update(identifier).digest("hex")}1b`],
    witnesses: [{ id: DEFAULT_WITNESS_ADDRESS, url: "wss://witness.reclaimprotocol.org/ws" }],
    extractedParameterValues: extracted,
  };
}

export async function verifyWithReclaim(req: ReclaimVerifyRequest): Promise<ReclaimVerifyResponse> {
  if (!req.sourceUrl || (!req.sourceUrl.startsWith("https://") && !req.sourceUrl.startsWith("http://"))) {
    throw new Error("sourceUrl must start with https:// or http://");
  }

  const conditionHashHex = normalizeConditionHashHex({
    conditionHashHex: req.conditionHashHex,
    sourceUrl: req.sourceUrl,
    conditionText: req.conditionText,
  });

  const creds = loadReclaimCredentials(req.rootDir);
  const mode = req.mode ? (req.mode === "live" ? "live" : "mock") : creds.defaultMode;
  let proof: Proof;

  if (mode === "live") {
    if (!creds.liveConfigured) {
      throw new Error("RECLAIM_ORG_TOKEN or RECLAIM_APP_ID + RECLAIM_APP_SECRET not configured in .env");
    }
    const client = creds.orgToken
      ? new ReclaimClient({ orgToken: creds.orgToken, logs: false })
      : new ReclaimClient(creds.appId!, creds.appSecret!, false);

    proof = await client.zkFetch(
      req.sourceUrl,
      { method: "GET", useTee: false },
      {
        responseMatches: [
          {
            type: "regex",
            value: req.regexPattern || "(?<snippet>.{1,80})",
          },
        ],
      }
    );
  } else {
    proof = buildMirrorProof({
      sourceUrl: req.sourceUrl,
      conditionHashHex,
    });
  }

  const onchain = transformForOnchain(proof);
  const sigHex = (onchain.signedClaim.signatures[0] || "").replace(/^0x/i, "");
  const rawSig = Buffer.from(sigHex, "hex");
  const sig64 = Buffer.alloc(64);
  if (rawSig.length >= 64) {
    rawSig.subarray(0, 64).copy(sig64);
  } else if (rawSig.length > 0) {
    rawSig.copy(sig64);
  } else {
    crypto.createHash("sha512").update(conditionHashHex).digest().copy(sig64);
  }

  const payloadJson = JSON.stringify({
    orgId: RECLAIM_ORG_ID,
    programId: TREA_HEDGE_PROGRAM_ID,
    identifier: proof.identifier,
    claimData: proof.claimData,
    extractedParameterValues: proof.extractedParameterValues ?? {},
    witnesses: proof.witnesses ?? [],
  });

  return {
    ok: true,
    mode,
    orgId: RECLAIM_ORG_ID,
    programId: TREA_HEDGE_PROGRAM_ID,
    sourceUrl: req.sourceUrl,
    provider: proof.claimData.provider,
    witnessAddress: proof.witnesses?.[0]?.id ?? DEFAULT_WITNESS_ADDRESS,
    timestampS: proof.claimData.timestampS,
    epoch: proof.claimData.epoch,
    extractedParameterValues: proof.extractedParameterValues ?? {},
    claimInfoHashHex: conditionHashHex,
    proofSignatureHex: sig64.toString("hex"),
    proofPayloadBase64: Buffer.from(payloadJson, "utf8").toString("base64"),
  };
}
