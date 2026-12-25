import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient, type QueryResult } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required.");
}

/**
 * Queries that run at the same time share one connection and leave together (pg's pipeline mode), so a page's
 * parallel loads cost one round trip to the database, not one per free connection (D-095). Each query is still its
 * own statement: one that fails leaves the others alone. Transactions take a connection of their own through connect().
 */
export class PipelinePool extends Pool {
  private shared: Promise<PoolClient> | undefined;
  private inFlight = 0;

  // Only the promise form: Drizzle uses no callbacks.
  override async query(...args: unknown[]): Promise<never> {
    const shared = (this.shared ??= this.checkOut());
    this.inFlight++;
    try {
      const client = await shared;
      return (await (client.query as (...a: unknown[]) => Promise<QueryResult>)(...args)) as never;
    } finally {
      // The last one out gives the connection back; the pool closes it if it broke.
      if (--this.inFlight === 0) {
        this.shared = undefined;
        shared.then((client) => client.off("error", ignore).release(), ignore);
      }
    }
  }

  private async checkOut() {
    const client = await this.connect();
    // A lost connection already fails its queries; without a listener its "error" event would end the process.
    return client.on("error", ignore);
  }
}
const ignore = () => {};

const globalForDb = globalThis as unknown as { pool?: Pool };
const pool =
  globalForDb.pool ??
  new PipelinePool({
    connectionString,
    pipeline: true,
    // Serverless hosts set DB_POOL_MAX=1 or 2: every function instance has its own pool.
    max: Number(process.env.DB_POOL_MAX) || 5,
    // Neon suspends idle computes; a short idle timeout drops connections before the server cuts them.
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS) || 10_000,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined,
  });

if (!globalForDb.pool) {
  // An idle client the server closed must not crash the process; the pool opens a new one on the next query.
  // Only for a new pool: the module is evaluated again per test file (and on hot reload) while the pool is shared.
  pool.on("error", (err) => console.error("db pool error:", err.message));
  if (process.env.NODE_ENV !== "production") {
    globalForDb.pool = pool;
  }
}

export const db = drizzle(pool);
