// Single production instance. Keep the database on the persistent host volume.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

let database: DatabaseSync | undefined;
export function ledger() {
  if (database) return database;
  const file = process.env.TOM_BILLING_DB;
  if (!file) throw new Error('Billing disabled');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS contracts(
      ref TEXT PRIMARY KEY, account TEXT NOT NULL, mp TEXT UNIQUE,
      status TEXT NOT NULL, checkout TEXT, modified INTEGER NOT NULL DEFAULT 0,
      synced INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS current_contract ON contracts(account)
      WHERE status != 'cancelled';
    CREATE TABLE IF NOT EXISTS charges(
      id TEXT PRIMARY KEY, ref TEXT NOT NULL REFERENCES contracts(ref),
      status TEXT NOT NULL, updated INTEGER NOT NULL, until_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS charges_by_contract ON charges(ref);
  `);
  database = db;
  return db;
}

export type Contract = {
  ref: string;
  account: string;
  mp: string | null;
  status: string;
  checkout: string | null;
  synced: number;
  created: number;
};
export function contract(account: string) {
  return ledger()
    .prepare("SELECT * FROM contracts WHERE account=? AND status!='cancelled'")
    .get(account) as Contract | undefined;
}
export function reserve(account: string) {
  ledger()
    .prepare(
      "INSERT OR IGNORE INTO contracts(ref,account,status,created) VALUES(?,?,'starting',?)"
    )
    .run('tom-' + randomUUID(), account, Date.now());
  return contract(account)!;
}
export function paidUntil(account: string) {
  const row = ledger()
    .prepare(
      `SELECT max(until_ms) AS expiry FROM charges JOIN contracts USING(ref)
    WHERE account=? AND charges.status='approved'`
    )
    .get(account);
  return Number(row?.expiry ?? 0);
}
export function arrangement(account: string) {
  for (const mode of ['INTERNAL', 'CUSTOM', 'RAG', 'LEGACY'] as const) {
    if (
      account &&
      process.env['TOM_BILLING_' + mode]
        ?.split(',')
        .some((id) => id.trim() === account)
    )
      return mode;
  }
  return null;
}
export function existingAccount(account: string) {
  return arrangement(account) !== null;
}
export function aiAllowed(account: string) {
  if (!process.env.TOM_BILLING_DB || existingAccount(account)) return true;
  return paidUntil(account) > Date.now();
}
export function endOfCycle(approved: number) {
  const d = new Date(approved);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1, 1);
  const last = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)
  ).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}
