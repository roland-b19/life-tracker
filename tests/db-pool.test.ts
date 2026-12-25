import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, describe, expect, it } from "vitest";
import { PipelinePool } from "@/server/db";

// D-095: queries that run together share one pipelined connection. `max: 1` proves nothing here needs a second one.
const pool = new PipelinePool({ connectionString: process.env.DATABASE_URL, pipeline: true, max: 1 });
afterAll(() => pool.end());

const pid = "select pg_backend_pid() as pid";

describe("PipelinePool [D-095]", () => {
  it("sends the queries of one moment on one connection, each with its own answer", async () => {
    const wide = new PipelinePool({ connectionString: process.env.DATABASE_URL, pipeline: true, max: 5 });
    const rows = await Promise.all([1, 2, 3].map((n) => wide.query(`${pid}, $1::int as n`, [n]) as Promise<{ rows: { pid: number; n: number }[] }>));
    expect(rows.map((r) => r.rows[0].n)).toEqual([1, 2, 3]);
    expect(new Set(rows.map((r) => r.rows[0].pid)).size).toBe(1);
    expect(wide.totalCount).toBe(1);
    await wide.end();
  });

  it("gives the connection back once the last query is done", async () => {
    await Promise.all([pool.query(pid), pool.query(pid)]);
    expect([pool.totalCount, pool.idleCount]).toEqual([1, 1]);
    const client = await pool.connect(); // a transaction gets it
    client.release();
  });

  it("lets one query fail without touching the ones beside it", async () => {
    const [before, bad, after] = await Promise.allSettled([pool.query("select 1"), pool.query("select 1 / $1::int", [0]), pool.query("select 2")]);
    expect([before.status, bad.status, after.status]).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });

  it("keeps a transaction apart: a query beside it does not join it", async () => {
    const wide = new PipelinePool({ connectionString: process.env.DATABASE_URL, pipeline: true, max: 2 });
    const tx = await wide.connect();
    await tx.query("begin");
    const inside = (await tx.query(pid)).rows[0].pid;
    const beside = ((await wide.query(pid)) as { rows: { pid: number }[] }).rows[0].pid;
    expect(beside).not.toBe(inside);
    await tx.query("rollback");
    tx.release();
    await wide.end();
  });

  it("fails the queries of a lost connection, then opens a new one", async () => {
    const lost = await Promise.allSettled([pool.query("select pg_terminate_backend(pg_backend_pid())"), pool.query("select 1")]);
    expect(lost.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(await pool.query("select 1")).toMatchObject({ rowCount: 1 });
  });

  it("never hands a lost connection to a transaction or a query that waited for it", async () => {
    const killed = pool.query("select pg_terminate_backend(pg_backend_pid())").catch(() => pool.query("select 1"));
    const waiting = pool.connect().then(async (tx) => {
      const { rowCount } = await tx.query("select 1");
      tx.release();
      return rowCount;
    });
    expect(await waiting).toBe(1);
    expect(await killed).toMatchObject({ rowCount: 1 });
  });

  // Drizzle's own transaction, on the only connection: were it not given back, the next query would wait forever.
  it.each([
    ["between two queries", async (lose: () => Promise<void>) => lose()],
    ["during a query", async (lose: () => Promise<void>, run: () => Promise<unknown>) => Promise.all([run(), lose()])],
  ])("survives a connection lost in a transaction, %s", async (_when, step) => {
    const other = new PipelinePool({ connectionString: process.env.DATABASE_URL, pipeline: true, max: 1 });
    const lost = drizzle(pool).transaction(async (tx) => {
      const backend = (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0].pid;
      const lose = async () => {
        await other.query("select pg_terminate_backend($1)", [backend]);
        await new Promise((done) => setTimeout(done, 50)); // the news reaches this side
      };
      await step(lose, () => tx.execute(sql`select pg_sleep(5)`));
      await tx.execute(sql`select 1`);
    });
    await expect(lost).rejects.toThrow();
    expect(await pool.query("select 1")).toMatchObject({ rowCount: 1 });
    expect(pool.totalCount).toBe(1);
    await other.end();
  });

  it("gives back a connection lost before the transaction's begin", async () => {
    await pool.query("select 1");
    pool.once("acquire", (client) => (client as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy());
    await expect(drizzle(pool).transaction(async (tx) => tx.execute(sql`select 1`))).rejects.toThrow();
    expect(await pool.query("select 1")).toMatchObject({ rowCount: 1 });
  });

  it("lets a waiting transaction go before the queries that came after it", async () => {
    const order: string[] = [];
    const first = pool.query("select pg_sleep(0.05)").then(() => order.push("first"));
    await new Promise((done) => setTimeout(done, 20)); // the first query is on its connection
    const transaction = pool.connect().then((tx) => {
      order.push("transaction");
      tx.release();
    });
    const later = pool.query("select pg_sleep(0.05)").then(() => order.push("later"));
    await Promise.all([first, transaction, later]);
    expect(order).toEqual(["first", "transaction", "later"]);
  });

  it("rejects when no connection can be made, and tries again on the next query", async () => {
    const nowhere = new PipelinePool({ connectionString: "postgres://nobody@127.0.0.1:1/none", pipeline: true });
    await expect(nowhere.query("select 1")).rejects.toThrow();
    await expect(Promise.all([nowhere.query("select 1"), nowhere.query("select 1")])).rejects.toThrow();
    await nowhere.end();
  });
});
