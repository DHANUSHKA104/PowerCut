import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactSensitive } from './safety.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_MODELS_BY_VENDOR = {
  google: 'gemini-3.5-flash-lite'
};

/**
 * Default non-secret runner for Omega CLI commands.
 * @param {string[]} omegaArgs
 * @param {number} [timeoutMs=10000]
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
async function defaultRunOmegaCli(omegaArgs, timeoutMs = 10000) {
  const { command, args } = await resolveOmegaCommand(omegaArgs);
  return execFileAsync(command, args, {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024
  });
}

/**
 * Resolves the safe, shell-free executable + leading args for invoking Omega CLI
 * across Windows (.cmd shim -> node omega-launch.cjs) and POSIX.
 * @param {string[]} omegaArgs
 * @returns {Promise<{ command: string, args: string[] }>}
 */
export async function resolveOmegaCommand(omegaArgs) {
  if (process.platform !== 'win32') {
    return { command: 'omega', args: omegaArgs };
  }

  try {
    const { stdout } = await execFileAsync('where.exe', ['omega'], {
      timeout: 5000,
      windowsHide: true
    });
    const firstPath = stdout.trim().split(/\r?\n/)[0];
    if (firstPath) {
      const launchPath = path.join(
        path.dirname(firstPath),
        'node_modules',
        '@future-agi',
        'omega',
        'omega-launch.cjs'
      );
      if (fs.existsSync(launchPath)) {
        return { command: process.execPath, args: [launchPath, ...omegaArgs] };
      }
    }
  } catch {
    // Fall back to direct invocation below.
  }

  return { command: 'omega', args: omegaArgs };
}

/**
 * Validates an Omega agent spec file using the installed omega CLI.
 * @param {string} specPath
 * @returns {Promise<{ ok: boolean, raw: string }>}
 */
export async function validateOmegaSpec(specPath) {
  try {
    const { stdout } = await defaultRunOmegaCli(['validate', '--spec', specPath, '--json'], 15000);
    const parsed = JSON.parse(stdout);
    return { ok: Boolean(parsed.ok), raw: stdout };
  } catch (error) {
    return {
      ok: false,
      raw: redactSensitive(error instanceof Error ? error.message : String(error))
    };
  }
}

/**
 * Extracts authenticated vendor and selected model from `omega doctor --json`.
 * @param {string} stdout
 * @returns {{ connected: boolean, vendor: string, model: string, source: string } | null}
 */
export function parseOmegaDoctorJson(stdout) {
  if (!stdout) {
    return null;
  }
  const report = JSON.parse(stdout);
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const credCheck = checks.find((c) => c.id === 'credentials');
  if (!credCheck || credCheck.status !== 'ok') {
    return null;
  }

  const chatCheck = checks.find((c) => c.id === 'chat-backend');
  const backendCheck = checks.find((c) => c.id === 'backend-vendor');

  const credVendorMatch = String(credCheck.measured || '').match(/key found:\s*([a-z0-9-]+)/i);
  const chatBackendMatch = String(chatCheck?.measured || '').match(/backend=([a-z0-9-]+)/i);
  const chatModelMatch = String(chatCheck?.measured || '').match(/model=([^\s·]+)/i);
  const vendorArrowMatch = String(backendCheck?.measured || '').match(/^([a-z0-9-]+)\s*→/i);

  const vendor = (
    chatBackendMatch?.[1] ||
    credVendorMatch?.[1] ||
    vendorArrowMatch?.[1] ||
    ''
  ).toLowerCase();

  if (!vendor || vendor === 'echo') {
    return null;
  }

  const reportedModel = chatModelMatch?.[1];
  const model =
    reportedModel && reportedModel !== 'echo'
      ? reportedModel
      : DEFAULT_MODELS_BY_VENDOR[vendor] || 'default';

  return {
    connected: true,
    vendor,
    model,
    source: 'omega-doctor'
  };
}

/**
 * Extracts manual API-key credentials (e.g. `google: apiKey (manual)`) from `omega auth status`.
 * Never inspects secret values or returns raw tokens.
 * @param {string} stdout
 * @returns {{ connected: boolean, vendor: string, model: string, source: string } | null}
 */
export function parseOmegaAuthStatus(stdout) {
  if (!stdout) {
    return null;
  }

  for (const rawLine of String(stdout).split(/\r?\n/)) {
    const match = /^\s*([a-z0-9-]+):\s+apiKey\b/i.exec(rawLine);
    if (match) {
      const vendor = match[1].toLowerCase();
      return {
        connected: true,
        vendor,
        model: DEFAULT_MODELS_BY_VENDOR[vendor] || 'default',
        source: 'omega-auth-status'
      };
    }
  }

  return null;
}

/**
 * Extracts connected OAuth/Gateway providers from `omega auth list --json`.
 * @param {string} stdout
 * @returns {{ connected: boolean, vendor: string, model: string, source: string } | null}
 */
export function parseOmegaAuthListJson(stdout) {
  if (!stdout) {
    return null;
  }
  const parsed = JSON.parse(stdout);
  const connectedProvider = (parsed.providers ?? []).find((p) => p.connected);
  if (!connectedProvider) {
    return null;
  }
  const vendor = String(connectedProvider.provider).toLowerCase();
  return {
    connected: true,
    vendor,
    model: DEFAULT_MODELS_BY_VENDOR[vendor] || 'default',
    source: 'omega-auth-list'
  };
}

/**
 * Detects Omega AI provider credentials without reading or printing raw secrets.
 * Checks explicit .env API key first, then `omega doctor --json`, then `omega auth status`
 * (which reports manual `apiKey` stores missed by `omega auth list --json`), then `omega auth list --json`.
 * @param {{ env?: Record<string, string | undefined>, runCli?: (args: string[], timeoutMs?: number) => Promise<{ stdout: string, stderr?: string }> }} [options]
 * @returns {Promise<{ connected: boolean, vendor: string, model: string, source: string }>}
 */
export async function getOmegaModelConfig(options = {}) {
  const env = options.env ?? process.env;
  const runCli = options.runCli ?? defaultRunOmegaCli;

  const envVendor = (env.OMEGA_VENDOR || '').trim().toLowerCase();
  const envModel = (env.OMEGA_MODEL || '').trim();
  const envApiKey = (env.OMEGA_MODEL_API_KEY || '').trim();

  if (envVendor && envModel && envApiKey) {
    return { connected: true, vendor: envVendor, model: envModel, source: 'env' };
  }

  try {
    const { stdout } = await runCli(['doctor', '--json'], 15000);
    const detected = parseOmegaDoctorJson(stdout);
    if (detected) {
      return detected;
    }
  } catch {
    // Continue to omega auth status probe.
  }

  try {
    const { stdout } = await runCli(['auth', 'status'], 10000);
    const detected = parseOmegaAuthStatus(stdout);
    if (detected) {
      return detected;
    }
  } catch {
    // Continue to omega auth list fallback.
  }

  try {
    const { stdout } = await runCli(['auth', 'list', '--json'], 10000);
    const detected = parseOmegaAuthListJson(stdout);
    if (detected) {
      return detected;
    }
  } catch {
    // Fall back to unconfigured echo state below.
  }

  return {
    connected: false,
    vendor: 'echo',
    model: 'echo',
    source: 'unconfigured'
  };
}

/**
 * Runs an Omega agent turn using an explicit spec and durable SQLite run store.
 * When an AI provider is authenticated, strictly uses that backend/model and never falls back to echo.
 * @param {object} options
 * @returns {Promise<{ status: string, vendor: string, model: string, output: string }>}
 */
export async function runOmegaAgentTurn({
  specPath,
  input,
  runStorePath = '.omega/runs.sqlite',
  modelConfig,
  runCli = defaultRunOmegaCli
}) {
  const cfg = modelConfig ?? (await getOmegaModelConfig({ runCli }));
  const args = [
    'run',
    '--spec',
    specPath,
    '--input',
    input,
    '--durable',
    '--run-store',
    runStorePath
  ];

  if (cfg.connected) {
    args.push('--backend', cfg.vendor, '--model', cfg.model);
  }

  try {
    const { stdout, stderr = '' } = await runCli(args, 60000);
    return {
      status: cfg.connected ? 'ok' : 'echo_only',
      vendor: cfg.vendor,
      model: cfg.model,
      output: redactSensitive(`${stdout}\n${stderr}`).trim()
    };
  } catch (error) {
    const detail = [error?.stderr, error?.stdout, error?.message]
      .filter(Boolean)
      .join(' | ');
    return {
      status: 'error',
      vendor: cfg.vendor,
      model: cfg.model,
      output: redactSensitive(detail || String(error))
    };
  }
}
