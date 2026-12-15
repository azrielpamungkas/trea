import fs from "node:fs";

const rpcUrl = process.argv[2] || "https://rpc.fokas.id";
const outFile = process.argv[3] || "snapshot.json";

const response = await fetch(rpcUrl, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "surfnet_exportSnapshot",
  }),
});

if (!response.ok) {
  throw new Error(`HTTP ${response.status}: ${await response.text()}`);
}

const raw = await response.text();
const payload = JSON.parse(raw);
if (payload.error) {
  throw new Error(`RPC error: ${JSON.stringify(payload.error)}`);
}

// Extract result.value from raw JSON text to preserve u64 integers (e.g. u64::MAX rentEpoch)
// without IEEE-754 float precision loss from JSON.parse/JSON.stringify.
function extractJsonObjectField(jsonText, fieldName) {
  const keyPattern = new RegExp(`"${fieldName}"\\s*:\\s*\\{`);
  const match = keyPattern.exec(jsonText);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < jsonText.length; i++) {
    const ch = jsonText[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return jsonText.slice(start, i + 1);
    }
  }
  return null;
}

const snapshotText = extractJsonObjectField(raw, "value") ?? extractJsonObjectField(raw, "result");
if (!snapshotText) {
  throw new Error("Could not extract snapshot object from RPC response");
}

fs.writeFileSync(outFile, snapshotText);
console.log(`Snapshot exported to ${outFile}`);
