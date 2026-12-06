/**
 * Read-only query API for coding sessions (POST /api/read): one SELECT, run inside a read-only transaction, so the
 * database itself refuses any write. Behind its own bearer token (SCOUT_READ_TOKEN); the site login is not accepted.
 * Pure helpers here; the route runs the query.
 */

/** Tables that hold sign-in material (the sealed broker sign-in, push subscriptions): never readable through the API. */
const PRIVATE = /\b(settings|dashboard_cache)\b/i;
/** Ways around the table check or out of the database. */
const ESCAPES = /\b(pg_\w+|information_schema|dblink\w*|query_to_xml\w*|table_to_xml\w*|database_to_xml\w*|lo_\w+|copy|set_config|current_setting)\b/i;

/** Pure: why this text may not run, or null when it may. One statement, a SELECT (or WITH … SELECT), no private tables. */
export function readSqlProblem(text: unknown): string | null {
  if (typeof text !== "string" || !text.trim()) return "send { sql: \"SELECT …\", params?: [] }";
  const sql = text.trim().replace(/;\s*$/, "");
  if (sql.length > 20_000) return "query too long";
  if (sql.includes(";")) return "one statement only";
  if (!/^(select|with)\b/i.test(sql)) return "only SELECT (or WITH … SELECT) is allowed";
  if (PRIVATE.test(sql)) return "the settings and dashboard_cache tables are not readable through this API";
  if (ESCAPES.test(sql)) return "system catalogs and server functions are not readable through this API";
  return null;
}

/** Pure: the path and method the site login lets through to the read API, which checks its own token. */
export const isReadApiRequest = (pathname: string, method: string): boolean => pathname === "/api/read" && method === "POST";
