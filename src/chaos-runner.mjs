import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { openCheckoutDb, seedCheckoutDb } from '../target-app/db.mjs';
import { auditCheckoutInvariants } from '../target-app/invariants.mjs';
import { redactSensitive, resolveWithinWorkspace } from './safety.mjs';

const execFileAsync = promisify(execFile);

/**
 * Creates a minimal, valid .git boundary inside sandboxDir directly via fs
 * so Tirion treats the sandbox as an independent repository without spawning git via PATH.
 * @param {string} sandboxDir
 */
function initMinimalGitBoundary(sandboxDir) {
  const gitDir = path.join(sandboxDir, '.git');
  fs.mkdirSync(path.join(gitDir, 'objects', 'info'), { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'objects', 'pack'), { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'refs', 'heads'), { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'refs', 'tags'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  fs.writeFileSync(
    path.join(gitDir, 'config'),
    '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n',
    'utf8'
  );
}

/**
 * Copies target-app into an isolated per-scenario sandbox folder inside .powercut-sandbox/
 * so Tirion repairs and fault tests never corrupt clean source files on main.
 * @param {string} rootDir
 * @param {string} scenarioId
 * @returns {string}
 */
export function prepareScenarioSandbox(rootDir, scenarioId) {
  const safeId = scenarioId.replaceAll(/[^a-zA-Z0-9_-]/g, '_');
  const sandboxDir = resolveWithinWorkspace(rootDir, `.powercut-sandbox/${safeId}`);
  const sourceTarget = resolveWithinWorkspace(rootDir, 'target-app');
  const destTarget = path.join(sandboxDir, 'target-app');

  fs.rmSync(sandboxDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.cpSync(sourceTarget, destTarget, { recursive: true });

  // Establish an independent workspace boundary so Tirion never climbs up to the parent .git root.
  initMinimalGitBoundary(sandboxDir);
  fs.writeFileSync(path.join(sandboxDir, 'tirion-settings.toml'), '# Isolated PowerCut scenario sandbox\n', 'utf8');

  return sandboxDir;
}

/**
 * Runs a single child worker inside sandboxDir and optionally pulls the plug (SIGKILL)
 * at faultAfter boundary using TrackedProcessRegistry.
 * @param {object} options
 * @returns {Promise<{ exitedNormally: boolean, killedAtBoundary: boolean, exitCode: number | null, signal: string | null, stdout: string, stderr: string }>}
 */
function runWorkerProcess({
  workerPath,
  dbPath,
  mode,
  orderId,
  idempotencyKey,
  qty,
  faultAfter,
  registry
}) {
  return new Promise((resolve, reject) => {
    const args = [
      workerPath,
      '--db',
      dbPath,
      '--mode',
      mode,
      '--order-id',
      orderId,
      '--idempotency-key',
      idempotencyKey,
      '--qty',
      String(qty)
    ];

    if (faultAfter) {
      args.push('--fault-after', faultAfter);
    }

    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    registry.register(child, `worker:${orderId}`);

    let stdout = '';
    let stderr = '';
    let killedAtBoundary = false;

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (faultAfter && !killedAtBoundary && text.includes(`AWAITING_FAULT_KILL:${faultAfter}`)) {
        killedAtBoundary = true;
        registry.killTrackedChild(child.pid, 'SIGKILL');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      reject(err);
    });

    child.once('exit', (code, signal) => {
      resolve({
        exitedNormally: !killedAtBoundary && code === 0,
        killedAtBoundary,
        exitCode: code,
        signal,
        stdout,
        stderr
      });
    });
  });
}

/**
 * Executes a real mid-transaction crash-consistency test in an isolated sandbox.
 * Kills the worker mid-flight, optionally replays a client retry with the same idempotency key,
 * and audits SQLite invariants for corruption.
 * @param {object} options
 */
export async function runChaosScenario({
  rootDir,
  scenario,
  engineMode = 'stepwise',
  registry
}) {
  const sandboxDir = prepareScenarioSandbox(rootDir, scenario.id);
  const workerPath = resolveWithinWorkspace(sandboxDir, 'target-app/worker.mjs');
  const dbPath = resolveWithinWorkspace(sandboxDir, 'data/checkout.db');

  const db = openCheckoutDb(dbPath);
  seedCheckoutDb(db);
  db.close();

  const idempotencyKey = `idem-${scenario.id}`;
  const crashRun = await runWorkerProcess({
    workerPath,
    dbPath,
    mode: engineMode,
    orderId: `ord-${scenario.id}-1`,
    idempotencyKey,
    qty: scenario.qty ?? 1,
    faultAfter: scenario.faultPoint,
    registry
  });

  let retryRun = null;
  if (scenario.variant === 'crash-and-retry') {
    retryRun = await runWorkerProcess({
      workerPath,
      dbPath,
      mode: engineMode,
      orderId: `ord-${scenario.id}-retry`,
      idempotencyKey,
      qty: scenario.qty ?? 1,
      faultAfter: '',
      registry
    });
  }

  const auditDb = openCheckoutDb(dbPath);
  const audit = auditCheckoutInvariants(auditDb, {
    userId: 'user-1',
    sku: 'sku-widget',
    idempotencyKey
  });
  auditDb.close();

  return {
    sandboxDir,
    dbPath,
    crashRun,
    retryRun,
    audit
  };
}

/**
 * Re-runs the mid-transaction SIGKILL chaos test and any sandbox tests inside sandboxDir
 * AFTER Tirion edits target-app/ to prove the repair actually eliminated state corruption.
 * @param {object} options
 * @returns {Promise<{ verified: boolean, crashRun: object, retryRun: object | null, audit: object, testsPassed: boolean, testsRan: number, testsOutput: string }>}
 */
export async function verifySandboxRepair({
  sandboxDir,
  scenario,
  engineMode = 'stepwise',
  registry
}) {
  const workerPath = resolveWithinWorkspace(sandboxDir, 'target-app/worker.mjs');
  const verifyDbPath = resolveWithinWorkspace(sandboxDir, 'data/checkout-verify.db');

  const db = openCheckoutDb(verifyDbPath);
  seedCheckoutDb(db);
  db.close();

  const idempotencyKey = `verify-idem-${scenario.id}`;
  const crashRun = await runWorkerProcess({
    workerPath,
    dbPath: verifyDbPath,
    mode: engineMode,
    orderId: `verify-ord-${scenario.id}-1`,
    idempotencyKey,
    qty: scenario.qty ?? 1,
    faultAfter: scenario.faultPoint,
    registry
  });

  let retryRun = null;
  if (scenario.variant === 'crash-and-retry') {
    retryRun = await runWorkerProcess({
      workerPath,
      dbPath: verifyDbPath,
      mode: engineMode,
      orderId: `verify-ord-${scenario.id}-retry`,
      idempotencyKey,
      qty: scenario.qty ?? 1,
      faultAfter: '',
      registry
    });
  }

  const auditDb = openCheckoutDb(verifyDbPath);
  const audit = auditCheckoutInvariants(auditDb, {
    userId: 'user-1',
    sku: 'sku-widget',
    idempotencyKey
  });
  auditDb.close();

  const testFiles = fs
    .readdirSync(resolveWithinWorkspace(sandboxDir, 'target-app'))
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => `target-app/${name}`);

  let testsPassed = true;
  let testsOutput = 'No sandbox regression tests generated.';

  if (testFiles.length > 0) {
    try {
      const childEnv = { ...process.env };
      delete childEnv.NODE_TEST_CONTEXT;
      const { stdout, stderr } = await execFileAsync(process.execPath, ['--test', ...testFiles], {
        cwd: sandboxDir,
        env: childEnv,
        timeout: 30000,
        windowsHide: true
      });
      testsOutput = redactSensitive(`${stdout}\n${stderr}`).trim();
    } catch (error) {
      testsPassed = false;
      testsOutput = redactSensitive(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    verified: audit.consistent && testsPassed,
    crashRun,
    retryRun,
    audit,
    testsPassed,
    testsRan: testFiles.length,
    testsOutput
  };
}
