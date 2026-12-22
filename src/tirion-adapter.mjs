import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveOmegaCommand } from './omega-adapter.mjs';
import { redactSensitive } from './safety.mjs';

const execFileAsync = promisify(execFile);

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
 * Invokes Tirion as an Omega-orchestrated CLI subagent inside an isolated sandbox
 * to patch a detected crash-consistency defect and add a regression test.
 * Never fabricates a fix when Tirion is not installed.
 * @param {object} options
 * @returns {Promise<{ status: string, output: string }>}
 */
export async function runTirionRepair({
  sandboxDir,
  scenario,
  violations,
  sonarIssues = []
}) {
  const tirionBin = process.env.TIRION_BIN || 'tirion';
  const status = await detectTirion(tirionBin);
  if (!status.installed || !status.path) {
    return {
      status: 'tirion_not_installed',
      output: 'Tirion CLI is not installed yet. Install Tirion to enable autonomous code repairs.'
    };
  }

  const sonarSummary =
    sonarIssues.length > 0
      ? `Open SonarQube issues to resolve: ${sonarIssues.map((i) => `${i.rule}:${i.message}`).join('; ')}`
      : 'Ensure the fix maintains zero SonarQube bugs, vulnerabilities, or code smells.';

  const taskPrompt = [
    `Fix the mid-transaction crash-consistency bug in target-app/processor.mjs for scenario "${scenario.id}" (faultPoint="${scenario.faultPoint}", variant="${scenario.variant}").`,
    `Observed SQLite invariant violations: ${violations.map((v) => `${v.code} (${v.detail})`).join('; ')}.`,
    `Requirements: wrap multi-step updates in an atomic SQLite transaction (BEGIN IMMEDIATE / COMMIT / ROLLBACK), enforce idempotency_key deduplication, avoid leaving stale locks, and add a verification test.`,
    sonarSummary
  ].join('\n');

  try {
    const { command, args } = await resolveOmegaCommand([
      'subagent',
      'run',
      '--command',
      status.path,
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
      '--writes-in=target-app',
      '--arg',
      '--timeout',
      '--arg',
      '180',
      '--task',
      taskPrompt,
      '--cwd',
      sandboxDir,
      '--json'
    ]);
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: 300000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    });
    return {
      status: 'repaired',
      output: redactSensitive(`${stdout}\n${stderr}`).trim()
    };
  } catch (error) {
    return {
      status: 'repair_failed',
      output: redactSensitive(error instanceof Error ? error.message : String(error))
    };
  }
}
