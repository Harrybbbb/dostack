import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";

function key(secret: string): Buffer {
  if (secret.length < 32) throw new Error("ENCRYPTION_KEY must be at least 32 characters");
  return Buffer.from(hkdfSync("sha256", secret, "agentos", "agentos-secrets-v1", 32));
}

/**
 * Encrypts a credential for storage (AES-256-GCM, key derived from
 * ENCRYPTION_KEY with HKDF). The output is versioned so keys can rotate later.
 */
export function encryptSecret(plaintext: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

/** Decrypts a value from `encryptSecret`. Throws if it was tampered with or the key is wrong. */
export function decryptSecret(stored: string, secret: string): string {
  const [version, iv, tag, data] = stored.split(":");
  if (version !== VERSION || !iv || !tag || !data) throw new Error("Unrecognised encrypted value");
  const decipher = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** The last four characters, for showing which credential is stored without revealing it. */
export function secretHint(plaintext: string): string {
  return plaintext.length > 8 ? `…${plaintext.slice(-4)}` : "…";
}
