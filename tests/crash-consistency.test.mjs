import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runChaosScenario } from '../src/chaos-runner.mjs';
import { TrackedProcessRegistry } from '../src/safety.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('stepwise checkout corrupts SQLite state when killed mid-transaction', async () => {
  const registry = new TrackedProcessRegistry();
  const scenarioId = 'test-stepwise-debit-kill';
  try {
    const result = await runChaosScenario({
      rootDir: ROOT_DIR,
      scenario: {
        id: scenarioId,
        title: 'Test stepwise kill after debit_wallet',
        faultPoint: 'debit_wallet',
        variant: 'crash-only',
        qty: 2
      },
      engineMode: 'stepwise',
      registry
    });

    assert.equal(result.crashRun.killedAtBoundary, true);
    assert.equal(result.audit.consistent, false);
    const codes = result.audit.violations.map((v) => v.code);
    assert.ok(codes.includes('WALLET_ORDER_MISMATCH'));
    assert.ok(codes.includes('STALE_LOCK_LEFT'));
  } finally {
    registry.killAllTracked();
    fs.rmSync(path.join(ROOT_DIR, '.powercut-sandbox', scenarioId), {
      recursive: true,
      force: true
    });
  }
});

test('atomic checkout preserves consistency and idempotency across mid-transaction SIGKILL + retry', async () => {
  const registry = new TrackedProcessRegistry();
  const scenarioId = 'test-atomic-debit-kill';
  try {
    const result = await runChaosScenario({
      rootDir: ROOT_DIR,
      scenario: {
        id: scenarioId,
        title: 'Test atomic kill after debit_wallet with retry',
        faultPoint: 'debit_wallet',
        variant: 'crash-and-retry',
        qty: 2
      },
      engineMode: 'atomic',
      registry
    });

    assert.equal(result.crashRun.killedAtBoundary, true);
    assert.equal(result.retryRun.exitedNormally, true);
    assert.equal(result.audit.consistent, true);
    assert.equal(result.audit.violations.length, 0);
    assert.equal(result.audit.snapshot.orderCount, 1);
    assert.equal(result.audit.snapshot.receiptCount, 1);
  } finally {
    registry.killAllTracked();
    fs.rmSync(path.join(ROOT_DIR, '.powercut-sandbox', scenarioId), {
      recursive: true,
      force: true
    });
  }
});
