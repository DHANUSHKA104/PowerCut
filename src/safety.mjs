import fs from 'node:fs';
import path from 'node:path';

/**
 * Error thrown when an operation attempts to escape the workspace or touch an untracked PID.
 */
export class SecurityBoundaryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecurityBoundaryError';
  }
}

/**
 * Resolves a target path and guarantees it remains strictly inside rootDir.
 * Prevents path traversal or reading/writing personal folders outside the workspace.
 * @param {string} rootDir
 * @param {string} targetPath
 * @returns {string}
 */
export function resolveWithinWorkspace(rootDir, targetPath) {
  const canonicalRoot = fs.realpathSync(path.resolve(rootDir));
  const candidate = path.resolve(canonicalRoot, targetPath);

  const relative = path.relative(canonicalRoot, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new SecurityBoundaryError(
      `Blocked path outside workspace boundary: ${targetPath}`
    );
  }

  if (fs.existsSync(candidate)) {
    const realTarget = fs.realpathSync(candidate);
    const realRel = path.relative(canonicalRoot, realTarget);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new SecurityBoundaryError(
        `Blocked symlink escape outside workspace boundary: ${targetPath}`
      );
    }
    return realTarget;
  }

  return candidate;
}

/**
 * Tracks child processes spawned by PowerCut so fault-injection kills
 * can NEVER target arbitrary OS processes.
 */
export class TrackedProcessRegistry {
  #children = new Map();

  /**
   * Registers a spawned ChildProcess instance.
   * @param {import('node:child_process').ChildProcess} child
   * @param {string} label
   */
  register(child, label) {
    if (!child || typeof child.pid !== 'number' || child.pid <= 0) {
      throw new SecurityBoundaryError('Cannot register process without a valid child PID.');
    }
    this.#children.set(child.pid, { child, label, registeredAt: Date.now() });
    child.once('exit', () => {
      this.#children.delete(child.pid);
    });
  }

  /**
   * Returns true if the PID belongs to an active PowerCut-spawned child.
   * @param {number} pid
   * @returns {boolean}
   */
  has(pid) {
    return this.#children.has(pid);
  }

  /**
   * Terminates ONLY a verified tracked child process.
   * @param {number} pid
   * @param {NodeJS.Signals} [signal='SIGKILL']
   * @returns {boolean}
   */
  killTrackedChild(pid, signal = 'SIGKILL') {
    const entry = this.#children.get(pid);
    if (!entry) {
      throw new SecurityBoundaryError(
        `Refused to terminate untracked PID ${String(pid)}. PowerCut may only kill its own child workers.`
      );
    }
    const killed = entry.child.kill(signal);
    this.#children.delete(pid);
    return killed;
  }

  /**
   * Terminates all remaining tracked children during shutdown.
   */
  killAllTracked() {
    for (const pid of [...this.#children.keys()]) {
      try {
        this.killTrackedChild(pid, 'SIGKILL');
      } catch {
        this.#children.delete(pid);
      }
    }
  }
}

const RAW_SECRET_PATTERNS = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /sk-[0-9A-Za-z\-_]{16,}/g,
  /ghp_[0-9A-Za-z]{20,}/g,
  /github_pat_[0-9A-Za-z_]{20,}/g,
  /sq[pu]_[0-9A-Za-z]{16,}/g
];

const BEARER_PATTERN = /(Bearer[ \t]+)[0-9A-Za-z\-._~+/=]+/gi;
const ENV_ASSIGN_PATTERN = /\b([A-Za-z0-9_]{1,64}[ \t]*=[ \t]*)([^\s"'`]+)/g;
const SENSITIVE_KEY_RE = /(?:API_KEY|TOKEN|SECRET|PASSWORD)[ \t]*=$/i;

const PII_PATTERNS = [
  /[A-Za-z]:\\Users\\[^\\/"'\r\n]+/gi,
  /\/Users\/[^/\r\n"']+/g,
  /\/home\/[^/\r\n"']+/g
];

function isAsciiLetter(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code) {
  return code >= 48 && code <= 57;
}

function isEmailLocalChar(ch) {
  const code = ch.codePointAt(0);
  return (
    isAsciiLetter(code) ||
    isAsciiDigit(code) ||
    ch === '.' ||
    ch === '_' ||
    ch === '%' ||
    ch === '+' ||
    ch === '-'
  );
}

function isEmailDomainChar(ch) {
  const code = ch.codePointAt(0);
  return isAsciiLetter(code) || isAsciiDigit(code) || ch === '.' || ch === '-';
}

function isValidEmailDomain(domain) {
  if (!domain || domain.startsWith('.') || domain.endsWith('.')) {
    return false;
  }
  const lastDot = domain.lastIndexOf('.');
  if (lastDot <= 0) {
    return false;
  }
  const tld = domain.slice(lastDot + 1);
  if (tld.length < 2) {
    return false;
  }
  for (const ch of tld) {
    if (!isAsciiLetter(ch.codePointAt(0))) {
      return false;
    }
  }
  return true;
}

/**
 * Redacts email addresses in linear O(n) time without backtracking regular expressions.
 * @param {string} text
 * @returns {string}
 */
function redactEmails(text) {
  let result = '';
  let cursor = 0;

  while (cursor < text.length) {
    const atIndex = text.indexOf('@', cursor);
    if (atIndex === -1) {
      result += text.slice(cursor);
      break;
    }

    let left = atIndex;
    while (left > cursor && isEmailLocalChar(text[left - 1])) {
      left -= 1;
    }

    let right = atIndex + 1;
    while (right < text.length && isEmailDomainChar(text[right])) {
      right += 1;
    }

    const localPart = text.slice(left, atIndex);
    const domainPart = text.slice(atIndex + 1, right);
    if (localPart.length > 0 && isValidEmailDomain(domainPart)) {
      result += `${text.slice(cursor, left)}<REDACTED_EMAIL>`;
      cursor = right;
    } else {
      result += text.slice(cursor, atIndex + 1);
      cursor = atIndex + 1;
    }
  }

  return result;
}

/**
 * Scrubs API keys, tokens, emails, and local user home paths from logs and reports.
 * @param {string} input
 * @returns {string}
 */
export function redactSensitive(input) {
  let output = String(input ?? '');

  for (const pattern of RAW_SECRET_PATTERNS) {
    output = output.replace(pattern, '[REDACTED_SECRET]');
  }

  output = output.replace(BEARER_PATTERN, (_match, prefix) => `${prefix}[REDACTED]`);
  output = output.replace(ENV_ASSIGN_PATTERN, (match, prefix) =>
    SENSITIVE_KEY_RE.test(prefix) ? `${prefix}[REDACTED]` : match
  );

  output = output.replace(PII_PATTERNS[0], '<USER_HOME>');
  output = output.replace(PII_PATTERNS[1], '<USER_HOME>');
  output = output.replace(PII_PATTERNS[2], '<USER_HOME>');
  output = redactEmails(output);

  return output;
}

/**
 * Loads key=value pairs from a local .env file inside workspace without overwriting
 * variables already supplied by the shell.
 * @param {string} rootDir
 * @returns {Record<string, string>}
 */
export function loadLocalEnv(rootDir) {
  const envPath = resolveWithinWorkspace(rootDir, '.env');
  const loaded = {};
  if (!fs.existsSync(envPath)) {
    return loaded;
  }

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    loaded[key] = value;
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return loaded;
}
