import Database from 'better-sqlite3'
import { chmodSync, closeSync, openSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export type Db = Database.Database

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCHEMA_PATH = join(__dirname, 'schema.sql')

export function openDatabase(path: string): Db {
  if (path !== ':memory:') makePrivate(path)
  const db = new Database(path)
  const schema = readFileSync(SCHEMA_PATH, 'utf8')
  db.exec(schema)
  migrateV1ToV2(db)
  return db
}

/** Messages and pair-code hashes live here. SQLite gives new -wal and -shm files the same mode. */
function makePrivate(path: string): void {
  closeSync(openSync(path, 'a', 0o600))
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try { chmodSync(file, 0o600) } catch { /* missing, or not the owner, as with some Docker volumes */ }
  }
}

/**
 * Adds `last_active_at` to `human` for existing v1 databases. Fresh databases
 * get the column from schema.sql directly and this is a no-op.
 */
function migrateV1ToV2(db: Db): void {
  const cols = db.pragma('table_info(human)') as Array<{ name: string }>
  if (!cols.some(c => c.name === 'last_active_at')) {
    db.exec('ALTER TABLE human ADD COLUMN last_active_at TEXT')
    db.exec('UPDATE human SET last_active_at = created_at WHERE last_active_at IS NULL')
  }
  db.exec('INSERT OR IGNORE INTO schema_version(version) VALUES (2)')
}

export function getSchemaVersion(db: Db): number {
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null }
  return row.v ?? 0
}

export function closeDatabase(db: Db): void {
  db.close()
}
