import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coverageDir = path.join(ROOT_DIR, 'coverage');
fs.mkdirSync(coverageDir, { recursive: true });

const result = spawnSync(
  process.execPath,
  [
    '--test',
    '--experimental-test-coverage',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=lcov',
    '--test-reporter-destination=coverage/lcov.info',
    'tests/*.test.mjs'
  ],
  {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    windowsHide: true
  }
);

process.exitCode = result.status ?? 1;
