import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DIRS = new Set([
  '.git',
  '.omega',
  '.powercut-sandbox',
  'node_modules',
  'coverage',
  'state'
]);

const FORBIDDEN_PATTERNS = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z\-_]{20,}/ },
  { name: 'OpenAI/generic sk key', regex: /sk-[0-9A-Za-z\-_]{20,}/ },
  { name: 'GitHub token', regex: /(ghp_|github_pat_)[0-9A-Za-z_]{16,}/ },
  { name: 'SonarQube token', regex: /sq[pu]_[0-9A-Za-z]{16,}/ },
  { name: 'Private key header', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Windows user home path', regex: /[A-Za-z]:\\Users\\[^\\\s"'`]+/i }
];

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name) || entry.name === '.env') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

const findings = [];
for (const file of walkFiles(ROOT_DIR)) {
  const rel = path.relative(ROOT_DIR, file).replaceAll('\\', '/');
  if (rel === 'scripts/security-check.mjs' || rel === 'src/safety.mjs' || rel === 'tests/safety.test.mjs') {
    continue;
  }
  const content = fs.readFileSync(file, 'utf8');
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.regex.test(content)) {
      findings.push({ file: rel, rule: rule.name });
    }
  }
}

if (findings.length > 0) {
  console.error('Security check FAILED. Remove sensitive patterns before committing:');
  for (const f of findings) {
    console.error(`- ${f.file}: matched ${f.rule}`);
  }
  process.exitCode = 1;
} else {
  console.log('Security check PASSED: zero secrets or local user paths detected.');
}
