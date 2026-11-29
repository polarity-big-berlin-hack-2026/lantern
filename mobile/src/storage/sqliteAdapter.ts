/**
 * Drop-in SQLite persistence adapter compatible with expo-sqlite (v14+ async API).
 *
 * Accepts any SQLite database handle implementing execAsync / getAllAsync / runAsync
 * so this file compiles cleanly before Expo is installed and works immediately
 * once expo-sqlite is wired in on Android.
 */

import type { EmergencyPlanCard } from "../types/contracts";
import type { CardPersistenceAdapter } from "./cardStore";
import type { KeyValueStorage } from "./localProfile";

export type SqliteBindPrimitive = string | number | null | boolean | Uint8Array;

export interface AsyncSqliteDatabase {
  execAsync(source: string): Promise<void>;
  getAllAsync<T>(source: string, ...params: SqliteBindPrimitive[]): Promise<T[]>;
  getFirstAsync<T>(
    source: string,
    ...params: SqliteBindPrimitive[]
  ): Promise<T | null>;
  runAsync(source: string, ...params: SqliteBindPrimitive[]): Promise<unknown>;
}

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS cards (
  card_id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  summary TEXT NOT NULL,
  keywords_text TEXT NOT NULL,
  card_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deleted_cards (
  card_id TEXT PRIMARY KEY NOT NULL,
  deleted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_store (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);
`;

export async function initLanternSqlite(
  db: AsyncSqliteDatabase
): Promise<void> {
  await db.execAsync(INIT_SQL);
}

export class SqliteCardPersistence implements CardPersistenceAdapter {
  private db: AsyncSqliteDatabase;

  constructor(db: AsyncSqliteDatabase) {
    this.db = db;
  }

  async loadAll(): Promise<EmergencyPlanCard[]> {
    const rows = await this.db.getAllAsync<{ card_json: string }>(
      "SELECT card_json FROM cards"
    );
    const cards: EmergencyPlanCard[] = [];
    for (const row of rows) {
      try {
        cards.push(JSON.parse(row.card_json) as EmergencyPlanCard);
      } catch {
        // Ignore corrupted row
      }
    }
    return cards;
  }

  async loadDeletedIds(): Promise<string[]> {
    try {
      const rows = await this.db.getAllAsync<{ card_id: string }>(
        "SELECT card_id FROM deleted_cards"
      );
      return rows
        .map((r) => r.card_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
    } catch {
      return [];
    }
  }

  async upsertMany(cards: EmergencyPlanCard[]): Promise<void> {
    for (const card of cards) {
      await this.db.runAsync(
        `INSERT OR REPLACE INTO cards
          (card_id, version, title, category, severity, summary, keywords_text, card_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        card.card_id,
        card.version,
        card.title,
        card.category,
        card.severity,
        card.summary,
        card.keywords.join(" "),
        JSON.stringify(card),
        card.updated_at
      );
      await this.db.runAsync(
        "DELETE FROM deleted_cards WHERE card_id = ?",
        card.card_id
      );
    }
  }

  async deleteMany(cardIds: string[]): Promise<void> {
    const deletedAt = new Date().toISOString();
    for (const id of cardIds) {
      await this.db.runAsync("DELETE FROM cards WHERE card_id = ?", id);
      await this.db.runAsync(
        "INSERT OR REPLACE INTO deleted_cards (card_id, deleted_at) VALUES (?, ?)",
        id,
        deletedAt
      );
    }
  }
}

export class SqliteKeyValueStorage implements KeyValueStorage {
  private db: AsyncSqliteDatabase;

  constructor(db: AsyncSqliteDatabase) {
    this.db = db;
  }

  async getItem(key: string): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ value: string }>(
      "SELECT value FROM kv_store WHERE key = ?",
      key
    );
    return row?.value ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)",
      key,
      value
    );
  }

  async removeItem(key: string): Promise<void> {
    await this.db.runAsync("DELETE FROM kv_store WHERE key = ?", key);
  }
}
