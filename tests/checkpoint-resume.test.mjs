import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CheckpointStore } from '../src/checkpoint.mjs';
import { advanceToNextPendingIndex, sleepAbortable } from '../src/cli.mjs';
import { buildScenarioCycle, buildScenarioMatrix } from '../src/scenarios.mjs';

const execFileAsync = promisify(execFile);
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('CheckpointStore supports atomic save and exact index resumption', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'powercut-ckpt-'));
  try {
    const store = new CheckpointStore(tmpDir);
    const scenarios = buildScenarioMatrix({ cycles: 1 });
    const created = store.createRun({ mode: 'audit', targetHours: 0, scenarios });
    assert.equal(created.currentIndex, 0);

    created.scenarios[0].status = 'done';
    created.scenarios[1].status = 'done';
    created.currentIndex = 2;
    created.currentStep = 'chaos_inject';
    store.save(created);

    const reloaded = store.load();
    assert.equal(reloaded.currentIndex, 2);
    assert.equal(reloaded.scenarios[0].status, 'done');
    assert.equal(reloaded.scenarios[2].status, 'pending');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI resumes from checkpoint after partial run without repeating completed scenarios', async () => {
  const cliPath = path.join(ROOT_DIR, 'src', 'cli.mjs');
  const statePath = path.join(ROOT_DIR, 'state', 'checkpoint.json');
  const logPath = path.join(ROOT_DIR, 'runs', 'night-shift.log');
  const reportPath = path.join(ROOT_DIR, 'reports', 'morning-report.md');

  const backupState = fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : null;
  const backupLog = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : null;
  const backupReport = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : null;

  try {
    await execFileAsync(process.execPath, [cliPath, 'run', '--mode', 'audit', '--limit', '2'], {
      cwd: ROOT_DIR,
      windowsHide: true
    });
    const afterPart1 = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(afterPart1.currentIndex, 2);
    assert.equal(afterPart1.totals.executed, 2);

    await execFileAsync(
      process.execPath,
      [cliPath, 'run', '--mode', 'audit', '--resume', '--limit', '2'],
      {
        cwd: ROOT_DIR,
        windowsHide: true
      }
    );
    const afterPart2 = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(afterPart2.currentIndex, 4);
    assert.equal(afterPart2.totals.executed, 4);
    assert.equal(afterPart2.resumptions, 1);
  } finally {
    if (backupState !== null) fs.writeFileSync(statePath, backupState, 'utf8');
    else fs.rmSync(statePath, { force: true });

    if (backupLog !== null) fs.writeFileSync(logPath, backupLog, 'utf8');
    else fs.rmSync(logPath, { force: true });

    if (backupReport !== null) fs.writeFileSync(reportPath, backupReport, 'utf8');
    else fs.rmSync(reportPath, { force: true });

    for (const scenario of buildScenarioCycle(1)) {
      fs.rmSync(path.join(ROOT_DIR, '.powercut-sandbox', scenario.id), {
        recursive: true,
        force: true
      });
    }
  }
});

test('advanceToNextPendingIndex skips done scenarios and sleepAbortable exits immediately on abort', async () => {
  const state = {
    currentIndex: 0,
    scenarios: [
      { id: 's1', status: 'done' },
      { id: 's2', status: 'done' },
      { id: 's3', status: 'pending' }
    ]
  };
  const nextIdx = advanceToNextPendingIndex(state);
  assert.equal(nextIdx, 2);
  assert.equal(state.currentIndex, 2);

  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 30);
  await sleepAbortable(10000, controller.signal);
  assert.ok(Date.now() - started < 1000);
});
