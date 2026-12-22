import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const INITIAL_WALLET_CENTS = 10000;
export const INITIAL_STOCK_QTY = 10;
export const UNIT_PRICE_CENTS = 1500;

/**
 * Opens a SQLite database connection and ensures the checkout schema exists.
 * @param {string} dbPath
 * @returns {DatabaseSync}
 */
export function openCheckoutDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS wallets (
      user_id TEXT PRIMARY KEY,
      balance_cents INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory (
      sku TEXT PRIMARY KEY,
      stock_qty INTEGER NOT NULL,
      reserved_qty INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS orders (
      order_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      qty INTEGER NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS receipts (
      receipt_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tx_locks (
      lock_key TEXT PRIMARY KEY,
      owner_pid INTEGER NOT NULL,
      acquired_at TEXT NOT NULL
    );
  `);
  return db;
}

/**
 * Resets and seeds deterministic baseline state for crash-consistency scenarios.
 * @param {DatabaseSync} db
 */
export function seedCheckoutDb(db) {
  db.exec(`
    DELETE FROM receipts;
    DELETE FROM orders;
    DELETE FROM tx_locks;
    DELETE FROM wallets;
    DELETE FROM inventory;
  `);

  db.prepare('INSERT INTO wallets (user_id, balance_cents) VALUES (?, ?)').run(
    'user-1',
    INITIAL_WALLET_CENTS
  );
  db.prepare('INSERT INTO inventory (sku, stock_qty, reserved_qty) VALUES (?, ?, ?)').run(
    'sku-widget',
    INITIAL_STOCK_QTY,
    0
  );
}
