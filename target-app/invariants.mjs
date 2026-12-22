import { INITIAL_STOCK_QTY, INITIAL_WALLET_CENTS } from './db.mjs';

/**
 * Audits SQLite tables after a mid-transaction crash (and optional retry)
 * to detect real financial, inventory, lock, or idempotency corruption.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ userId?: string, sku?: string, idempotencyKey?: string }} [context]
 * @returns {{ consistent: boolean, violations: Array<{ code: string, detail: string }>, snapshot: object }}
 */
export function auditCheckoutInvariants(db, context = {}) {
  const userId = context.userId ?? 'user-1';
  const sku = context.sku ?? 'sku-widget';
  const violations = [];

  const wallet = db
    .prepare('SELECT balance_cents FROM wallets WHERE user_id = ?')
    .get(userId);
  const item = db
    .prepare('SELECT stock_qty, reserved_qty FROM inventory WHERE sku = ?')
    .get(sku);
  const orders = db
    .prepare('SELECT order_id, idempotency_key, qty, total_cents FROM orders WHERE user_id = ?')
    .all(userId);
  const receipts = db
    .prepare('SELECT receipt_id, order_id, amount_cents FROM receipts WHERE user_id = ?')
    .all(userId);
  const locks = db.prepare('SELECT lock_key, owner_pid FROM tx_locks').all();

  const totalOrderCents = orders.reduce((sum, o) => sum + o.total_cents, 0);
  const totalOrderQty = orders.reduce((sum, o) => sum + o.qty, 0);
  const actualSpentCents = INITIAL_WALLET_CENTS - (wallet?.balance_cents ?? 0);
  const actualStockMissing = INITIAL_STOCK_QTY - (item?.stock_qty ?? 0);

  if (actualSpentCents !== totalOrderCents) {
    violations.push({
      code: 'WALLET_ORDER_MISMATCH',
      detail: `Wallet debited ${actualSpentCents} cents, but recorded orders total ${totalOrderCents} cents.`
    });
  }

  if (actualStockMissing !== totalOrderQty || (item?.reserved_qty ?? 0) !== 0) {
    violations.push({
      code: 'INVENTORY_ORPHAN_RESERVE',
      detail: `Inventory missing=${actualStockMissing}, reserved=${item?.reserved_qty ?? 0}, orderedQty=${totalOrderQty}.`
    });
  }

  if (locks.length > 0) {
    violations.push({
      code: 'STALE_LOCK_LEFT',
      detail: `Found ${locks.length} unreleased transaction lock(s): ${locks.map((l) => l.lock_key).join(', ')}.`
    });
  }

  const receiptOrderIds = new Set(receipts.map((r) => r.order_id));
  for (const order of orders) {
    if (!receiptOrderIds.has(order.order_id)) {
      violations.push({
        code: 'MISSING_RECEIPT',
        detail: `Order ${order.order_id} exists without a corresponding receipt.`
      });
    }
  }

  if (context.idempotencyKey) {
    const matching = orders.filter((o) => o.idempotency_key === context.idempotencyKey);
    if (matching.length > 1) {
      violations.push({
        code: 'DUPLICATE_IDEMPOTENT_ORDER',
        detail: `Idempotency key ${context.idempotencyKey} produced ${matching.length} orders.`
      });
    }
  }

  return {
    consistent: violations.length === 0,
    violations,
    snapshot: {
      walletCents: wallet?.balance_cents ?? null,
      stockQty: item?.stock_qty ?? null,
      reservedQty: item?.reserved_qty ?? null,
      orderCount: orders.length,
      receiptCount: receipts.length,
      lockCount: locks.length
    }
  };
}
