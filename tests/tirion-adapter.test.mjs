import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareScenarioSandbox } from '../src/chaos-runner.mjs';
import { SecurityBoundaryError } from '../src/safety.mjs';
import {
  buildTirionOmegaSubagentArgs,
  runTirionRepair
} from '../src/tirion-adapter.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('prepareScenarioSandbox isolates Tirion with its own git root and settings marker', () => {
  const id = 'test-sandbox-boundary';
  const sandboxDir = prepareScenarioSandbox(ROOT_DIR, id);
  try {
    assert.equal(fs.existsSync(path.join(sandboxDir, '.git')), true);
    assert.equal(fs.existsSync(path.join(sandboxDir, 'tirion-settings.toml')), true);
    assert.equal(fs.existsSync(path.join(sandboxDir, 'target-app', 'processor.mjs')), true);
    const topLevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: sandboxDir,
      encoding: 'utf8',
      windowsHide: true
    }).trim();
    assert.equal(path.resolve(topLevel), path.resolve(sandboxDir));
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
});

test('buildTirionOmegaSubagentArgs confines Tirion workspace to sandboxDir', () => {
  const args = buildTirionOmegaSubagentArgs({
    tirionPath: 'C:\\Tools\\tirion.exe',
    sandboxDir: 'C:\\Work\\powercut\\.powercut-sandbox\\s1',
    taskPrompt: 'Fix transaction'
  });

  assert.ok(args.includes('subagent'));
  assert.ok(args.includes('-C'));
  assert.ok(args.includes('C:\\Work\\powercut\\.powercut-sandbox\\s1'));
  assert.ok(args.includes('workspace'));
  assert.ok(args.includes('--prompt-permission-mode'));
  assert.ok(args.includes('allow-and-record'));
  assert.ok(args.includes('240'));
  assert.ok(args.includes('--timeout-ms'));
  assert.ok(args.includes('250000'));
  assert.equal(args.some((a) => a.startsWith('--writes-in')), false);
});

test('runTirionRepair refuses sandbox outside rootDir', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-root-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-out-'));
  try {
    await assert.rejects(
      () =>
        runTirionRepair({
          rootDir,
          sandboxDir: outsideDir,
          scenario: { id: 's1', faultPoint: 'debit_wallet', variant: 'crash-only' },
          violations: [{ code: 'WALLET_ORDER_MISMATCH', detail: 'mismatch' }]
        }),
      SecurityBoundaryError
    );
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('runTirionRepair detects no_changes vs repaired based on real file modifications', async () => {
  const tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-sbx-'));
  const targetAppDir = path.join(tmpSandbox, 'target-app');
  fs.mkdirSync(targetAppDir, { recursive: true });
  const procPath = path.join(targetAppDir, 'processor.mjs');
  fs.writeFileSync(procPath, 'export const v = 1;\n', 'utf8');

  try {
    const missingResult = await runTirionRepair({
      sandboxDir: tmpSandbox,
      scenario: { id: 's1', faultPoint: 'debit_wallet', variant: 'crash-only' },
      violations: [{ code: 'WALLET_ORDER_MISMATCH', detail: 'mismatch' }],
      detectTirionFn: async () => ({ installed: false, path: null })
    });
    assert.equal(missingResult.status, 'tirion_not_installed');

    const mockDetect = async () => ({ installed: true, path: '/mock/tirion' });

    const noChangeResult = await runTirionRepair({
      sandboxDir: tmpSandbox,
      scenario: { id: 's1', faultPoint: 'debit_wallet', variant: 'crash-only' },
      violations: [{ code: 'WALLET_ORDER_MISMATCH', detail: 'mismatch' }],
      detectTirionFn: mockDetect,
      runOmegaSubagent: async () => ({ stdout: '{"ok":true}', stderr: '' })
    });
    assert.equal(noChangeResult.status, 'no_changes');
    assert.deepEqual(noChangeResult.filesChanged, []);

    const changedResult = await runTirionRepair({
      sandboxDir: tmpSandbox,
      scenario: { id: 's1', faultPoint: 'debit_wallet', variant: 'crash-only' },
      violations: [{ code: 'WALLET_ORDER_MISMATCH', detail: 'mismatch' }],
      detectTirionFn: mockDetect,
      runOmegaSubagent: async () => {
        fs.writeFileSync(procPath, 'export const v = 2;\n', 'utf8');
        return { stdout: '{"ok":true}', stderr: '' };
      }
    });
    assert.equal(changedResult.status, 'repaired');
    assert.deepEqual(changedResult.filesChanged, ['processor.mjs']);

    const errResult = await runTirionRepair({
      sandboxDir: tmpSandbox,
      scenario: { id: 's1', faultPoint: 'debit_wallet', variant: 'crash-only' },
      violations: [{ code: 'WALLET_ORDER_MISMATCH', detail: 'mismatch' }],
      detectTirionFn: mockDetect,
      runOmegaSubagent: async () => {
        const err = new Error('subagent failed');
        err.stderr = 'fatal error for alice@example.com';
        throw err;
      }
    });
    assert.equal(errResult.status, 'repair_failed');
    assert.equal(errResult.output.includes('alice@example.com'), false);
    assert.ok(errResult.output.includes('<REDACTED_EMAIL>'));
  } finally {
    fs.rmSync(tmpSandbox, { recursive: true, force: true });
  }
});
