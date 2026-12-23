import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveOmegaCommand } from './omega-adapter.mjs';
import { redactSensitive, resolveWithinWorkspace } from './safety.mjs';

const execFileAsync = promisify(execFile);

function hashDirFiles(dirPath) {
  const snapshot = {};
  if (!fs.existsSync(dirPath)) {
    return snapshot;
  }
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isFile()) {
      const fullPath = path.join(dirPath, entry.name);
      snapshot[entry.name] = crypto
        .createHash('sha256')
        .update(fs.readFileSync(fullPath))
        .digest('hex');
    }
  }
  return snapshot;
}

/**
 * Checks if the Tirion CLI binary is installed via PATH or standard Windows LocalAppData install.
 * @param {string} [tirionBin='tirion']
 * @returns {Promise<{ installed: boolean, path: string | null }>}
 */
export async function detectTirion(tirionBin = process.env.TIRION_BIN || 'tirion') {
  if (path.isAbsolute(tirionBin) && fs.existsSync(tirionBin)) {
    return { installed: true, path: tirionBin };
  }

  try {
    const checker = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await execFileAsync(checker, [tirionBin], {
      timeout: 5000,
      windowsHide: true
    });
    const firstLine = stdout.trim().split(/\r?\n/)[0] || null;
    if (firstLine) {
      return { installed: true, path: firstLine };
    }
  } catch {
    // Fall through to standard user install location check.
  }

  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const localAppExe = path.join(process.env.LOCALAPPDATA, 'Programs', 'tirion', 'tirion.exe');
    if (fs.existsSync(localAppExe)) {
      return { installed: true, path: localAppExe };
    }
  }

  return { installed: false, path: null };
}

/**
 * Builds the exact Omega subagent CLI arguments for invoking Tirion headlessly
 * strictly confined to sandboxDir/target-app.
 * @param {{ tirionPath: string, sandboxDir: string, taskPrompt: string }} params
 * @returns {string[]}
 */
export function buildTirionOmegaSubagentArgs({ tirionPath, sandboxDir, taskPrompt }) {
  return [
    'subagent',
    'run',
    '--command',
    tirionPath,
    '--arg',
    '-C',
    '--arg',
    sandboxDir,
    '--arg',
    '--access',
    '--arg',
    'workspace',
    '--arg',
    '--prompt',
    '--arg',
    '-',
    '--arg',
    '--format',
    '--arg',
    'result-json',
    '--arg',
    '--prompt-permission-mode',
    '--arg',
    'allow-and-record',
    '--arg',
    '--timeout',
    '--arg',
    '240',
    '--task',
    taskPrompt,
    '--cwd',
    sandboxDir,
    '--timeout-ms',
    '250000',
    '--json'
  ];
}

/**
 * Invokes Tirion as an Omega-orchestrated CLI subagent inside an isolated sandbox
 * to patch a detected crash-consistency defect and add a regression test.
 * Never fabricates fixes or substitutes simulated output.
 * @param {object} options
 * @returns {Promise<{ status: string, filesChanged: string[], output: string }>}
 */
export async function runTirionRepair({
  rootDir,
  sandboxDir,
  scenario,
  violations,
  diagnosis = '',
  sonarIssues = [],
  runOmegaSubagent,
  detectTirionFn = detectTirion
}) {
  if (rootDir) {
    resolveWithinWorkspace(rootDir, path.relative(rootDir, sandboxDir));
  }

  const targetAppDir = resolveWithinWorkspace(sandboxDir, 'target-app');

  const tirionBin = process.env.TIRION_BIN || 'tirion';
  const status = await detectTirionFn(tirionBin);
  if (!status.installed || !status.path) {
    return {
      status: 'tirion_not_installed',
      filesChanged: [],
      output: 'Tirion CLI is not installed yet. Install Tirion to enable autonomous code repairs.'
    };
  }

  const beforeHashes = hashDirFiles(targetAppDir);

  const sonarSummary =
    sonarIssues.length > 0
      ? `Open SonarQube issues to resolve: ${sonarIssues.map((i) => `${i.rule}:${i.message}`).join('; ')}`
      : 'Ensure the fix maintains zero SonarQube bugs, vulnerabilities, or code smells.';

  const taskPrompt = [
    `You are inside an isolated sandbox workspace. Edit ONLY files inside ./target-app/ here.`,
    `Fix the mid-transaction crash-consistency bug in target-app/processor.mjs (specifically executeCheckoutStepwise) for scenario "${scenario.id}" (faultPoint="${scenario.faultPoint}", variant="${scenario.variant}").`,
    `Observed SQLite invariant violations: ${violations.map((v) => `${v.code} (${v.detail})`).join('; ')}.`,
    diagnosis ? `Omega Crash Auditor diagnosis: ${diagnosis.slice(0, 300)}` : '',
    `Requirements: update executeCheckoutStepwise in target-app/processor.mjs so multi-step updates run inside a single SQLite BEGIN IMMEDIATE / COMMIT / ROLLBACK transaction, enforce idempotency_key deduplication, never leave unreleased tx_locks on crash, keep await onBoundary(...) hooks working, and write a concise regression test in target-app/repair.test.mjs then run "node --test target-app/repair.test.mjs".`,
    sonarSummary
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const omegaArgs = buildTirionOmegaSubagentArgs({
      tirionPath: status.path,
      sandboxDir,
      taskPrompt
    });

    let rawResult;
    if (runOmegaSubagent) {
      rawResult = await runOmegaSubagent(omegaArgs);
    } else {
      const { command, args } = await resolveOmegaCommand(omegaArgs);
      rawResult = await execFileAsync(command, args, {
        timeout: 300000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024
      });
    }

    const afterHashes = hashDirFiles(targetAppDir);
    const filesChanged = Object.keys({ ...beforeHashes, ...afterHashes }).filter(
      (name) => beforeHashes[name] !== afterHashes[name]
    );

    const combinedOutput = redactSensitive(
      `${rawResult.stdout ?? ''}\n${rawResult.stderr ?? ''}`
    ).trim();

    if (filesChanged.length === 0) {
      return {
        status: 'no_changes',
        filesChanged,
        output: combinedOutput || 'Tirion completed without modifying files in target-app.'
      };
    }

    return {
      status: 'repaired',
      filesChanged,
      output: combinedOutput
    };
  } catch (error) {
    const detail = [error?.stderr, error?.stdout, error?.message]
      .filter(Boolean)
      .join(' | ');
    return {
      status: 'repair_failed',
      filesChanged: [],
      output: redactSensitive(detail || String(error))
    };
  }
}
