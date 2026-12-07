import { Pool, PoolClient, types } from "pg";

types.setTypeParser(1082, (value) => value);

export const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 12,
  connectionTimeoutMillis: 5000,
});
// PostgreSQL invalidates idle connections on restart. The pool discards them and
// the readiness check gates incoming traffic until new connections succeed.
db.on("error", (error: NodeJS.ErrnoException) => {
  console.error(
    JSON.stringify({
      event: "db.connection-lost",
      code: error.code ?? "unknown",
    }),
  );
});
export const pool = db;

export async function transaction<T>(
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
