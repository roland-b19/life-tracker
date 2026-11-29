import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/server/auth", async () => (await import("./auth")).authModule);
import { authState, seedUser } from "./auth";

import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { claudeConnections } from "@/db/schema";
import { connectClaudeAction, disconnectClaudeAction, restoreClaudeConnectionAction } from "@/actions/claude-connection";
import { decryptToken, encryptToken, getClaudeConnection, getClaudeToken } from "@/lib/claude-connection";
import { refused, succeeded } from "./succeeded";
import { SIGNED_OUT } from "@/lib/validations/result";

const TOKEN = "sk-ant-oat01-test-token-abcdefghijklmnopqrstuvwxyz";

/** A value in the format written before D-055: no user bound. */
function legacySeal(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.CLAUDE_TOKEN_KEY!, "base64"), iv);
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), data].map((p) => (typeof p === "string" ? p : p.toString("base64"))).join(":");
}

describe("Claude connection", () => {
  beforeAll(() => {
    process.env.CLAUDE_TOKEN_KEY = randomBytes(32).toString("base64");
    vi.stubEnv("NEXT_PUBLIC_CLAUDE_ENABLED", "true");
  });

  afterEach(() => {
    authState.id = "";
  });

  it("encrypts with a fresh IV for one user, and rejects a tampered value or another user", () => {
    const a = encryptToken(TOKEN, "user-a");
    expect(a.startsWith("v2:")).toBe(true);
    expect(a).not.toContain(TOKEN);
    expect(encryptToken(TOKEN, "user-a")).not.toBe(a);
    expect(decryptToken(a, "user-a")).toBe(TOKEN);
    expect(() => decryptToken(a, "user-b")).toThrow();

    const [v, iv, tag, data] = a.split(":");
    const flipped = Buffer.from(data, "base64");
    flipped[0] ^= 1;
    expect(() => decryptToken([v, iv, tag, flipped.toString("base64")].join(":"), "user-a")).toThrow();
  });

  it("reads a v1 row and writes it back as v2 for its user", async () => {
    const owner = await seedUser();
    await db.insert(claudeConnections).values({ userId: owner, tokenEncrypted: legacySeal(TOKEN) });

    expect(await getClaudeToken(owner)).toBe(TOKEN);
    const [row] = await db.select().from(claudeConnections).where(eq(claudeConnections.userId, owner));
    expect(row.tokenEncrypted.startsWith("v2:")).toBe(true);
    expect(decryptToken(row.tokenEncrypted, owner)).toBe(TOKEN);
    expect(await getClaudeToken(owner)).toBe(TOKEN);
  });

  it("answers a v1 row's Undo copy as v2, and refuses a v1 Undo value", async () => {
    const owner = await seedUser();
    const OLD = `${TOKEN}-old`;
    await db.insert(claudeConnections).values({ userId: owner, tokenEncrypted: legacySeal(OLD) });
    authState.id = owner;

    const replaced = succeeded(await connectClaudeAction({ token: TOKEN }));
    expect(replaced.previous!.tokenEncrypted.startsWith("v2:")).toBe(true);
    succeeded(await restoreClaudeConnectionAction(replaced.previous!));
    expect(await getClaudeToken(owner)).toBe(OLD);

    await expect(
      restoreClaudeConnectionAction({ tokenEncrypted: legacySeal(TOKEN), connectedAt: new Date().toISOString() }),
    ).rejects.toThrow();
    expect(await getClaudeToken(owner)).toBe(OLD);
  });

  it("stores only ciphertext and returns the token only to its owner", async () => {
    const owner = await seedUser();
    const stranger = await seedUser();
    authState.id = owner;

    const res = succeeded(await connectClaudeAction({ token: `  ${TOKEN}  ` }));

    expect(res.connectedAt).toBeTruthy();
    const [row] = await db.select().from(claudeConnections).where(eq(claudeConnections.userId, owner));
    expect(row.tokenEncrypted).not.toContain(TOKEN);
    expect(await getClaudeToken(owner)).toBe(TOKEN);
    expect(await getClaudeToken(stranger)).toBeNull();
    expect(await getClaudeConnection(stranger)).toBeNull();
  });

  it("rejects anything that is not a setup-token", async () => {
    authState.id = await seedUser();
    for (const token of ["", "hello", "sk-ant-short", `sk-ant-${"a".repeat(30)}; rm -rf /`]) {
      expect(await connectClaudeAction({ token })).toHaveProperty("error");
    }
    expect(await getClaudeConnection(authState.id)).toBeNull();
  });

  it("disconnect removes only the caller's connection", async () => {
    const owner = await seedUser();
    const stranger = await seedUser();
    authState.id = stranger;
    await connectClaudeAction({ token: TOKEN });
    authState.id = owner;
    await connectClaudeAction({ token: TOKEN });

    await disconnectClaudeAction();

    expect(await getClaudeConnection(owner)).toBeNull();
    expect(await getClaudeConnection(stranger)).not.toBeNull();
  });

  it("undoes a replace and a disconnect, and refuses a value that does not decrypt", async () => {
    const owner = await seedUser();
    const stranger = await seedUser();
    const OLD = `${TOKEN}-old`;
    authState.id = owner;
    await connectClaudeAction({ token: OLD });
    const replaced = succeeded(await connectClaudeAction({ token: TOKEN }));
    expect(await getClaudeToken(owner)).toBe(TOKEN);
    await restoreClaudeConnectionAction(replaced.previous!);
    expect(await getClaudeToken(owner)).toBe(OLD);

    const gone = succeeded(await disconnectClaudeAction());
    expect(await getClaudeConnection(owner)).toBeNull();
    await restoreClaudeConnectionAction(gone.previous!);
    expect(await getClaudeToken(owner)).toBe(OLD);

    await expect(
      restoreClaudeConnectionAction({ tokenEncrypted: "v1:AAAA:AAAA:AAAA", connectedAt: new Date().toISOString() }),
    ).rejects.toThrow();

    // The stranger restoring the owner's ciphertext is refused and stores nothing; the owner's row stays as it was.
    const [ownerRow] = await db.select().from(claudeConnections).where(eq(claudeConnections.userId, owner));
    authState.id = stranger;
    await expect(restoreClaudeConnectionAction(gone.previous!)).rejects.toThrow();
    expect(await getClaudeConnection(stranger)).toBeNull();
    authState.id = owner;
    expect(await db.select().from(claudeConnections).where(eq(claudeConnections.userId, owner))).toEqual([ownerRow]);
  });

  it("refuses signed-out callers in people's words, before anything is read or written", async () => {
    const signedOut = refused(SIGNED_OUT);
    expect(await restoreClaudeConnectionAction({ tokenEncrypted: "x", connectedAt: new Date().toISOString() })).toEqual(signedOut);
    expect(await connectClaudeAction({ token: TOKEN })).toEqual(signedOut);
    expect(await disconnectClaudeAction()).toEqual(signedOut);
  });

  it("stores a restored date from the future as now [MORE-13]", async () => {
    const owner = await seedUser();
    authState.id = owner;
    const before = Date.now();
    const sealed = encryptToken(TOKEN, owner);
    const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const back = succeeded(await restoreClaudeConnectionAction({ tokenEncrypted: sealed, connectedAt: future }));
    const stored = (await getClaudeConnection(owner))!.connectedAt.getTime();
    expect(stored).toBeGreaterThanOrEqual(before);
    expect(stored).toBeLessThanOrEqual(Date.now());
    expect(new Date(back.connectedAt).getTime()).toBe(stored);
    // A past date is kept as sent.
    const past = new Date(Date.now() - 3 * 86_400_000);
    await restoreClaudeConnectionAction({ tokenEncrypted: sealed, connectedAt: past.toISOString() });
    expect((await getClaudeConnection(owner))!.connectedAt.getTime()).toBe(past.getTime());
  });
});
