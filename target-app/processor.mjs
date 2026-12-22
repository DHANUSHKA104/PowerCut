import crypto from 'node:crypto';
import { UNIT_PRICE_CENTS } from './db.mjs';

export const WORKFLOW_BOUNDARIES = [
  'acquire_lock',
  'reserve_inventory',
  'debit_wallet',
  'create_order',
  'emit_receipt',
  'release_lock'
];

/**
 * Executes checkout as separate non-atomic SQLite writes.
 * Used as the fault-injection subject inside isolated sandboxes so PowerCut
 * can trigger real mid-transaction crash corruption.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} params
 * @param {(step: string) => Promise<void>} [onBoundary]
 */
export async function executeCheckoutStepwise(db, params, onBoundary = async () => {}) {
  const { orderId, idempotencyKey, userId, sku, qty } = params;
  const totalCents = qty * UNIT_PRICE_CENTS;
  const now = new Date().toISOString();
  const lockKey = `checkout:${userId}:${sku}`;

  db.prepare(
    'INSERT OR REPLACE INTO tx_locks (lock_key, owner_pid, acquired_at) VALUES (?, ?, ?)'
  ).run(lockKey, process.pid, now);
  await onBoundary('acquire_lock');

  const item = db.prepare('SELECT stock_qty FROM inventory WHERE sku = ?').get(sku);
  if (!item || item.stock_qty < qty) {
    throw new Error(`Insufficient stock for ${sku}`);
  }
  db.prepare(
    'UPDATE inventory SET stock_qty = stock_qty - ?, reserved_qty = reserved_qty + ? WHERE sku = ?'
  ).run(qty, qty, sku);
  await onBoundary('reserve_inventory');

  const wallet = db.prepare('SELECT balance_cents FROM wallets WHERE user_id = ?').get(userId);
  if (!wallet || wallet.balance_cents < totalCents) {
    throw new Error(`Insufficient wallet balance for ${userId}`);
  }
  db.prepare('UPDATE wallets SET balance_cents = balance_cents - ? WHERE user_id = ?').run(
    totalCents,
    userId
  );
  await onBoundary('debit_wallet');

  db.prepare(
    'INSERT INTO orders (order_id, idempotency_key, user_id, sku, qty, total_cents, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(orderId, idempotencyKey, userId, sku, qty, totalCents, 'confirmed', now);
  db.prepare('UPDATE inventory SET reserved_qty = reserved_qty - ? WHERE sku = ?').run(qty, sku);
  await onBoundary('create_order');

  const receiptId = `rcpt-${crypto.randomBytes(4).toString('hex')}`;
  db.prepare(
    'INSERT INTO receipts (receipt_id, order_id, user_id, amount_cents, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(receiptId, orderId, userId, totalCents, now);
  await onBoundary('emit_receipt');

  db.prepare('DELETE FROM tx_locks WHERE lock_key = ?').run(lockKey);
  await onBoundary('release_lock');

  return { orderId, receiptId, totalCents, idempotentReplay: false };
}

/**
 * Executes checkout inside an atomic SQLite transaction with idempotency
 * protection so crashing at any boundary leaves zero partial state.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} params
 * @param {(step: string) => Promise<void>} [onBoundary]
 */
export async function executeCheckoutAtomic(db, params, onBoundary = async () => {}) {
  const { orderId, idempotencyKey, userId, sku, qty } = params;
  const totalCents = qty * UNIT_PRICE_CENTS;
  const now = new Date().toISOString();

  await onBoundary('acquire_lock');

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare('SELECT order_id, total_cents FROM orders WHERE idempotency_key = ?')
      .get(idempotencyKey);
    if (existing) {
      db.exec('COMMIT');
      return {
        orderId: existing.order_id,
        totalCents: existing.total_cents,
        idempotentReplay: true
      };
    }

    const item = db.prepare('SELECT stock_qty FROM inventory WHERE sku = ?').get(sku);
    if (!item || item.stock_qty < qty) {
      throw new Error(`Insufficient stock for ${sku}`);
    }

    const wallet = db.prepare('SELECT balance_cents FROM wallets WHERE user_id = ?').get(userId);
    if (!wallet || wallet.balance_cents < totalCents) {
      throw new Error(`Insufficient wallet balance for ${userId}`);
    }

    db.prepare('UPDATE inventory SET stock_qty = stock_qty - ? WHERE sku = ?').run(qty, sku);
    await onBoundary('reserve_inventory');

    db.prepare('UPDATE wallets SET balance_cents = balance_cents - ? WHERE user_id = ?').run(
      totalCents,
      userId
    );
    await onBoundary('debit_wallet');

    db.prepare(
      'INSERT INTO orders (order_id, idempotency_key, user_id, sku, qty, total_cents, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(orderId, idempotencyKey, userId, sku, qty, totalCents, 'confirmed', now);
    await onBoundary('create_order');

    const receiptId = `rcpt-${crypto.randomBytes(4).toString('hex')}`;
    db.prepare(
      'INSERT INTO receipts (receipt_id, order_id, user_id, amount_cents, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(receiptId, orderId, userId, totalCents, now);
    await onBoundary('emit_receipt');

    db.exec('COMMIT');
    await onBoundary('release_lock');

    return { orderId, receiptId, totalCents, idempotentReplay: false };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Already rolled back or closed.
    }
    throw err;
  }
}
