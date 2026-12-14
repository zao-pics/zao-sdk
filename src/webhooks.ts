const DEFAULT_TOLERANCE_SEC = 300;
const encoder = new TextEncoder();

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === "string" ? encoder.encode(input) : input;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Constant-time byte comparison over equal-length digests (never short-circuits on mismatch). */
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function computeHmacSha256(secret: string, message: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto subtle API is unavailable in this runtime (Node >= 18 required)");
  }
  const key = await subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await subtle.sign("HMAC", key, message as BufferSource);
  return new Uint8Array(sigBuffer);
}

export interface ParsedWebhookSignature {
  timestamp: number;
  signatures: string[];
}

export function parseWebhookSignatureHeader(signatureHeader: string): ParsedWebhookSignature | null {
  if (!signatureHeader || typeof signatureHeader !== "string") return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const rawPart of signatureHeader.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "t") {
      if (!/^\d+$/.test(val)) return null;
      const parsed = Number(val);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
      timestamp = parsed;
    } else if (key === "v1" && val) {
      signatures.push(val);
    }
  }

  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/**
 * Generates an `X-Zao-Signature` header (`t=<unix_sec>,v1=<hex_hmac_sha256>`) using Web Crypto.
 */
export async function signWebhookPayload(
  payload: string | Uint8Array,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000),
): Promise<{ signature: string; timestamp: number }> {
  const prefix = encoder.encode(`${timestampSec}.`);
  const digest = await computeHmacSha256(secret, concatBytes(prefix, toBytes(payload)));
  return {
    timestamp: timestampSec,
    signature: `t=${timestampSec},v1=${bytesToHex(digest)}`,
  };
}

export interface VerifyWebhookOptions {
  /** Override current Unix epoch seconds (useful for deterministic tests). */
  nowSec?: number;
}

/**
 * Verifies a Zao webhook `X-Zao-Signature` header (`t=<ts>,v1=<hex>`) using Web Crypto HMAC-SHA256
 * with constant-time comparison and replay-window enforcement (`toleranceSec`, default 300s).
 */
export async function verifyWebhookSignature(
  payload: string | Uint8Array,
  signatureHeader: string,
  secret: string,
  toleranceSec: number = DEFAULT_TOLERANCE_SEC,
  options?: VerifyWebhookOptions,
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;

  const parsed = parseWebhookSignatureHeader(signatureHeader);
  if (!parsed) return false;

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (toleranceSec > 0 && Math.abs(nowSec - parsed.timestamp) > toleranceSec) {
    return false;
  }

  const signedMessage = concatBytes(encoder.encode(`${parsed.timestamp}.`), toBytes(payload));
  const expectedDigest = await computeHmacSha256(secret, signedMessage);

  let matched = false;
  for (const candidateHex of parsed.signatures) {
    const candidateBytes = hexToBytes(candidateHex);
    if (candidateBytes && constantTimeEqual(expectedDigest, candidateBytes)) {
      matched = true;
    }
  }
  return matched;
}
