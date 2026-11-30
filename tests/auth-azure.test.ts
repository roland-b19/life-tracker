import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import type { Account, User } from "next-auth";

// The jwt callback reads the sign-in request's user agent from next/headers; the real request scope is covered by
// tests/e2e/settings.spec.ts, which signs in through the running app.
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Mozilla/5.0" }) }));

const env = process.env as Record<string, string | undefined>;
const KEYS = [
  "AUTH_DEV",
  "AUTH_PROVIDER",
  "AUTH_ISSUER",
  "AUTH_AZURE_TENANT_ID",
  "AUTH_AZURE_CLIENT_ID",
  "AUTH_AZURE_CLIENT_SECRET",
  "AUTH_GITHUB_ID",
  "AUTH_GITHUB_SECRET",
  "OWNER_ALLOWLIST",
  "NEXT_PHASE",
];
const ISSUER = "https://issuer.example.com/v2.0";

async function load() {
  vi.resetModules();
  const { authOptions } = await import("@/auth");
  const { db } = await import("@/server/db");
  const { users } = await import("@/db/schema");
  return { authOptions, db, users };
}

// The ID token's `sub` differs per app, `oid` is the person: the allowlist holds the oid.
const azureAccount = (sub: string) => ({ provider: "azure-ad", providerAccountId: sub, type: "oauth" }) as Account;

describe("Azure sign-in with an owner allowlist", () => {
  const ownerOid = randomUUID();
  const otherOid = randomUUID();
  const ownerSub = randomUUID();
  const otherSub = randomUUID();

  beforeEach(() => {
    delete env.AUTH_PROVIDER;
    env.AUTH_ISSUER = ISSUER;
    env.AUTH_AZURE_TENANT_ID = "t";
    env.AUTH_AZURE_CLIENT_ID = "c";
    env.AUTH_AZURE_CLIENT_SECRET = "s";
    env.OWNER_ALLOWLIST = ownerOid;
  });

  // The owner a test signs in, removed after it so no Azure user stays behind in the test database.
  afterEach(async () => {
    for (const key of KEYS) delete env[key];
    const admin = new Pool({ connectionString: process.env.DATABASE_URL_MIGRATE });
    await admin.query("DELETE FROM users WHERE issuer = $1 AND subject = ANY($2)", [ISSUER, [ownerSub, otherSub]]);
    await admin.end();
  });

  it("lets the owner in and keys the user on issuer and sub, not on the oid", async () => {
    const { authOptions, db, users } = await load();
    const user = { id: "" } as User;
    const allowed = await authOptions.callbacks!.signIn!({
      user,
      account: azureAccount(ownerSub),
      profile: { sub: ownerSub, oid: ownerOid },
    } as never);
    expect(allowed).toBe(true);
    expect(user.id).toBeTruthy();
    const rows = await db.select().from(users).where(eq(users.subject, ownerSub));
    expect(rows).toHaveLength(1);
    expect(rows[0].issuer).toBe(ISSUER);
  });

  it("denies another tenant member before any users row is created", async () => {
    const { authOptions, db, users } = await load();
    const user = { id: "" } as User;
    const allowed = await authOptions.callbacks!.signIn!({
      user,
      account: azureAccount(otherSub),
      profile: { sub: otherSub, oid: otherOid },
    } as never);
    expect(allowed).toBe(false);
    expect(await db.select().from(users).where(eq(users.subject, otherSub))).toHaveLength(0);
  });

  it("denies a profile without an oid, or with an empty or non-text one, before any users row is created", async () => {
    const { authOptions, db, users } = await load();
    for (const profile of [{ sub: ownerSub }, { sub: ownerSub, oid: "" }, { sub: ownerSub, oid: 42 }, undefined]) {
      const user = { id: "" } as User;
      expect(await authOptions.callbacks!.signIn!({ user, account: azureAccount(ownerSub), profile } as never)).toBe(
        false,
      );
    }
    expect(await db.select().from(users).where(eq(users.subject, ownerSub))).toHaveLength(0);
  });

  it("stores the oid on the token at sign-in only", async () => {
    const { authOptions } = await load();
    const user = { id: "" } as User;
    await authOptions.callbacks!.signIn!({
      user,
      account: azureAccount(ownerSub),
      profile: { sub: ownerSub, oid: ownerOid },
    } as never);
    const jwt = (token: Record<string, unknown>, signingIn: boolean) =>
      authOptions.callbacks!.jwt!({
        token,
        user: signingIn ? user : undefined,
        account: signingIn ? azureAccount(ownerSub) : null,
        profile: signingIn ? { sub: ownerSub, oid: ownerOid } : undefined,
      } as never) as Promise<{ userId?: string; entraOid?: string; githubId?: string }>;

    const token = await jwt({}, true);
    expect(token).toMatchObject({ userId: user.id, entraOid: ownerOid });
    expect(token.githubId).toBeUndefined();
    // A refresh keeps what the token already has.
    expect((await jwt({ ...token }, false)).entraOid).toBe(ownerOid);
  });

  it("stops trusting a token once its oid leaves the allowlist, with no database query", async () => {
    const { authOptions, db } = await load();
    const queries = (["select", "insert", "update", "delete", "execute"] as const).map((m) => vi.spyOn(db, m));
    const session = (userId?: string, entraOid?: string, sid?: string) =>
      authOptions.callbacks!.session!({
        session: { user: { name: "x" }, expires: "" },
        token: { userId, entraOid, sid },
      } as never) as unknown as Promise<{ user: { id?: string }; sid?: string }>;

    const sid = randomUUID();
    const owner = await session(randomUUID(), ownerOid, sid);
    expect(owner.user.id).toBeTruthy();
    expect(owner.sid).toBe(sid);
    expect((await session(randomUUID(), otherOid)).user.id).toBeUndefined();
    expect((await session(undefined, undefined)).user.id).toBeUndefined();

    // Removing the owner's oid revokes the token that was valid a moment ago.
    env.OWNER_ALLOWLIST = otherOid;
    expect((await session(randomUUID(), ownerOid, sid)).user.id).toBeUndefined();
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });

  it("revokes a token without an oid, so a sign-in without the claim never passes", async () => {
    const { authOptions } = await load();
    const session = (token: Record<string, unknown>) =>
      authOptions.callbacks!.session!({ session: { user: { name: "x" }, expires: "" }, token } as never) as unknown as Promise<{
        user: { id?: string };
      }>;
    expect((await session({ userId: randomUUID() })).user.id).toBeUndefined();
    expect((await session({ userId: randomUUID(), entraOid: ownerOid })).user.id).toBeTruthy();
  });

  it("refuses to start without an allowlist at runtime, but builds without one", async () => {
    delete env.OWNER_ALLOWLIST;
    await expect(load()).rejects.toThrow("OWNER_ALLOWLIST");
    env.OWNER_ALLOWLIST = "   ";
    await expect(load()).rejects.toThrow("OWNER_ALLOWLIST");
    delete env.OWNER_ALLOWLIST;
    env.NEXT_PHASE = "phase-production-build";
    await expect(load()).resolves.toBeDefined();
  });

  it("keeps the OIDC settings check first", async () => {
    delete env.AUTH_AZURE_TENANT_ID;
    delete env.OWNER_ALLOWLIST;
    await expect(load()).rejects.toThrow("AUTH_AZURE_TENANT_ID");
  });

  it("does not touch dev sessions or GitHub sessions", async () => {
    // Dev credentials: no Entra settings, no allowlist, and a token with no oid still passes.
    for (const key of ["AUTH_AZURE_TENANT_ID", "AUTH_AZURE_CLIENT_ID", "AUTH_AZURE_CLIENT_SECRET", "AUTH_ISSUER", "OWNER_ALLOWLIST"]) {
      delete env[key];
    }
    env.AUTH_DEV = "true";
    const session = async (token: Record<string, unknown>) => {
      const { authOptions } = await load();
      return (await authOptions.callbacks!.session!({
        session: { user: { name: "x" }, expires: "" },
        token,
      } as never)) as unknown as { user: { id?: string } };
    };
    expect((await session({ userId: randomUUID() })).user.id).toBeTruthy();
    const dev = { id: "" } as User;
    const { authOptions } = await load();
    expect(await authOptions.callbacks!.signIn!({ user: dev, account: { provider: "credentials" } } as never)).toBe(true);

    // GitHub: the githubId decides, and an Azure oid is never asked for.
    delete env.AUTH_DEV;
    env.AUTH_PROVIDER = "github";
    env.AUTH_GITHUB_ID = "id";
    env.AUTH_GITHUB_SECRET = "secret";
    env.OWNER_ALLOWLIST = "123";
    expect((await session({ userId: randomUUID(), githubId: "123" })).user.id).toBeTruthy();
    expect((await session({ userId: randomUUID(), githubId: "124" })).user.id).toBeUndefined();
  });
});
