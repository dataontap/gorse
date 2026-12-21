// Shared AES-256-CBC secret encryption used by routes that persist
// brand/partner credentials. Mirrors the helper originally inlined in
// server/routes.ts (search "encryptSecret"). Storing it in one module so
// other features (Task #246 brand MCP configs, etc.) can reuse the same
// key derivation without duplicating logic.

import crypto from "crypto";
import fs from "fs";
import path from "path";

const KEY_FILE = path.join(process.cwd(), ".local", ".credential_key");

function resolveEncryptionKey(): string {
  const fromEnv = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  try {
    if (fs.existsSync(KEY_FILE)) {
      const v = fs.readFileSync(KEY_FILE, "utf-8").trim();
      if (v && v.length >= 16) return v;
    }
  } catch {
    /* fall through */
  }
  const newKey = crypto.randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
    fs.writeFileSync(KEY_FILE, newKey, { mode: 0o600 });
  } catch {
    console.warn(
      "[secret-crypto] Could not persist encryption key — using ephemeral key.",
    );
  }
  return newKey;
}

let cachedKey: Buffer | null = null;
function getKey(): Buffer {
  if (cachedKey) return cachedKey;
  const src = Buffer.from(resolveEncryptionKey(), "utf-8");
  const key = Buffer.alloc(32);
  src.copy(key, 0, 0, Math.min(src.length, 32));
  cachedKey = key;
  return key;
}

export function encryptSecret(plaintext: string | null | undefined): string | null {
  if (!plaintext) return null;
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", getKey(), iv);
  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  return `${iv.toString("hex")}:${encrypted}`;
}

export function decryptSecret(ciphertext: string | null | undefined): string | null {
  if (!ciphertext) return null;
  if (!ciphertext.includes(":")) return ciphertext;
  try {
    const [ivHex, enc] = ciphertext.split(":");
    const iv = Buffer.from(ivHex, "hex");
    const decipher = crypto.createDecipheriv("aes-256-cbc", getKey(), iv);
    let decrypted = decipher.update(enc, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  } catch {
    return null;
  }
}

export function maskSecret(val: string | null | undefined): string {
  if (!val) return "";
  const dec = decryptSecret(val);
  if (!dec || dec.length <= 8) return "••••••••";
  return dec.slice(0, 4) + "••••••••" + dec.slice(-4);
}
