import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db";
import { claudeConnections } from "@/db/schema";

// AES-256-GCM with a random 96-bit IV. "v2" binds the ciphertext to its user (the user id is the associated data,
// D-055), so a stored or Undo copy opens only for that user. "v1" has no user bound: rows written before D-055 are still
// read, and rewritten as "v2" on their next read.
const CURRENT = "v2";
const LEGACY = "v1";

function key(): Buffer {
  const k = Buffer.from(process.env.CLAUDE_TOKEN_KEY ?? "", "base64");
  if (k.length !== 32) throw new Error("CLAUDE_TOKEN_KEY must be 32 bytes, base64-encoded.");
  return k;
}

export function encryptToken(token: string, userId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(userId, "utf8"));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [CURRENT, iv, cipher.getAuthTag(), data].map((p) => (typeof p === "string" ? p : p.toString("base64"))).join(":");
}

/** A stored token that cannot be read: an unknown format, or one that does not open (another key or user). A missing or malformed key is not this. */
export class UnreadableToken extends Error {
  constructor() {
    super("The stored token cannot be read.");
    this.name = "UnreadableToken";
  }
}

function open(stored: string, userId: string, versions: string[]): string {
  const [version, iv, tag, data] = stored.split(":");
  if (!versions.includes(version) || !iv || !tag || !data) throw new UnreadableToken();
  const k = key(); // outside the try: a bad key is a setup error, not an unreadable token
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64"));
    if (version === CURRENT) decipher.setAAD(Buffer.from(userId, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new UnreadableToken();
  }
}

/** The token a stored value holds for this user: a "v2" value of another user throws. */
export const decryptToken = (stored: string, userId: string) => open(stored, userId, [CURRENT, LEGACY]);

const isLegacy = (stored: string) => stored.startsWith(`${LEGACY}:`);

/** A "v1" value as "v2" for its user; any other value as it is (one that does not open is refused where it is used). */
function upgraded(stored: string, userId: string): string {
  if (!isLegacy(stored)) return stored;
  try {
    return encryptToken(decryptToken(stored, userId), userId);
  } catch {
    return stored;
  }
}

export async function saveClaudeToken(userId: string, token: string) {
  const tokenEncrypted = encryptToken(token, userId);
  const [row] = await db
    .insert(claudeConnections)
    .values({ userId, tokenEncrypted })
    .onConflictDoUpdate({ target: claudeConnections.userId, set: { tokenEncrypted, connectedAt: new Date() } })
    .returning({ connectedAt: claudeConnections.connectedAt });
  return row;
}

/**
 * What was stored before a replace or disconnect, still encrypted, so Undo can put it back; null when nothing was. A
 * "v1" value comes back as "v2", the only one Undo accepts.
 */
export async function getStoredConnection(userId: string) {
  const [row] = await db
    .select({ tokenEncrypted: claudeConnections.tokenEncrypted, connectedAt: claudeConnections.connectedAt })
    .from(claudeConnections)
    .where(eq(claudeConnections.userId, userId));
  return row ? { ...row, tokenEncrypted: upgraded(row.tokenEncrypted, userId) } : null;
}

export async function deleteClaudeToken(userId: string) {
  await db.delete(claudeConnections).where(eq(claudeConnections.userId, userId));
}

/**
 * Undo: writes a previously stored (encrypted) token back. It must be a "v2" value that opens for this user, or it is
 * refused and nothing is stored, so another user's copy gives the caller nothing (D-055). A date in the future (a clock
 * ahead, or a crafted call) is stored as now. Answers the date stored.
 */
export async function restoreClaudeConnection(userId: string, tokenEncrypted: string, wantedAt: Date) {
  open(tokenEncrypted, userId, [CURRENT]);
  const now = new Date();
  const connectedAt = wantedAt > now ? now : wantedAt;
  await db
    .insert(claudeConnections)
    .values({ userId, tokenEncrypted, connectedAt })
    .onConflictDoUpdate({ target: claudeConnections.userId, set: { tokenEncrypted, connectedAt } });
  return connectedAt;
}

/** When the owner connected Claude, or null. Never returns the token. */
export async function getClaudeConnection(userId: string) {
  const [row] = await db
    .select({ connectedAt: claudeConnections.connectedAt })
    .from(claudeConnections)
    .where(eq(claudeConnections.userId, userId));
  return row ?? null;
}

/** The owner's decrypted token, server-side only; null when not connected. A "v1" row is written back as "v2". */
export async function getClaudeToken(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ tokenEncrypted: claudeConnections.tokenEncrypted })
    .from(claudeConnections)
    .where(eq(claudeConnections.userId, userId));
  if (!row) return null;
  const token = decryptToken(row.tokenEncrypted, userId);
  if (isLegacy(row.tokenEncrypted)) {
    // Only the value read: a token another tab saved meanwhile stays.
    await db
      .update(claudeConnections)
      .set({ tokenEncrypted: encryptToken(token, userId) })
      .where(and(eq(claudeConnections.userId, userId), eq(claudeConnections.tokenEncrypted, row.tokenEncrypted)));
  }
  return token;
}
