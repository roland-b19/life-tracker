import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient, type PoolConfig, type QueryResult } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required.");
}

/** Queries sharing one connection: how many are under way, and the error that ended its use. */
type Batch = { client: Promise<PoolClient>; ready: boolean; inFlight: number; failed?: Error };

/**
 * Queries that run at the same time share one connection and leave together (pg's pipeline mode), so a page's
 * parallel loads cost one round trip to the database, not one per free connection (D-095). Each query is still its
 * own statement: one that fails leaves the others alone. Transactions take a connection of their own through connect().
 */
export class PipelinePool extends Pool {
  private batch: Batch | undefined;

  constructor(config: PoolConfig) {
    super(config);
    // pg-pool listens only to idle connections. One lost while in use already fails its queries, but its "error"
    // event would end the process without a listener.
    this.on("connect", (client) => client.on("error", ignore));
    this.on("acquire", (client) => client.on("error", giveBack));
    this.on("release", (_error, client) => client.off("error", giveBack));
  }

  // Only the promise form: Drizzle uses no callbacks.
  override async query(...args: unknown[]): Promise<never> {
    // Someone waits for a connection: queries from now on line up behind them instead of keeping this one busy.
    if (this.batch?.ready && this.waitingCount > 0) this.batch = undefined;
    const batch = (this.batch ??= this.newBatch());
    batch.inFlight++;
    try {
      const client = await batch.client;
      return (await (client.query as (...a: unknown[]) => Promise<QueryResult>)(...args)) as never;
    } catch (error) {
      // The connection may be lost: no new query joins it, and the pool closes it (as Pool.query does on any error).
      batch.failed = error as Error;
      if (this.batch === batch) this.batch = undefined;
      throw error;
    } finally {
      // The last one out gives the connection back.
      if (--batch.inFlight === 0) {
        if (this.batch === batch) this.batch = undefined;
        batch.client.then((client) => client.release(batch.failed), ignore);
      }
    }
  }

  private newBatch() {
    const batch: Batch = { client: this.connect(), ready: false, inFlight: 0 };
    batch.client.then(() => (batch.ready = true), ignore);
    return batch;
  }
}
const ignore = () => {};
/**
 * Frees a lost connection's place in the pool at once. Its user's own release() then does nothing: Drizzle never
 * calls it when a transaction's `begin` fails, and with a full pool every later query would wait forever.
 */
function giveBack(this: PoolClient, error: Error) {
  const release = this.release;
  this.release = ignore;
  release(error);
}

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
