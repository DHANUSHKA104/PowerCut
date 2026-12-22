import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  loadLocalEnv,
  redactSensitive,
  resolveWithinWorkspace,
  SecurityBoundaryError,
  TrackedProcessRegistry
} from '../src/safety.mjs';

test('resolveWithinWorkspace blocks directory traversal outside root', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'powercut-safe-'));
  try {
    const inside = resolveWithinWorkspace(tmpRoot, 'runs/night-shift.log');
    assert.ok(inside.startsWith(fs.realpathSync(tmpRoot)));

    assert.throws(
      () => resolveWithinWorkspace(tmpRoot, '../../Windows/System32'),
      SecurityBoundaryError
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('TrackedProcessRegistry refuses to kill untracked OS PIDs', () => {
  const registry = new TrackedProcessRegistry();
  assert.throws(() => registry.killTrackedChild(process.pid), SecurityBoundaryError);
  assert.throws(() => registry.killTrackedChild(999999), SecurityBoundaryError);
});

test('redactSensitive masks API keys, emails, and user home directories including spaces', () => {
  const sample =
    'API_KEY=AIzaSyDummySecretValue1234567890 path=C:\\Users\\Alice Smith\\secret email=alice@example.com';
  const redacted = redactSensitive(sample);
  assert.equal(redacted.includes('AIzaSyDummySecretValue1234567890'), false);
  assert.equal(redacted.includes('Alice'), false);
  assert.equal(redacted.includes('Smith'), false);
  assert.equal(redacted.includes('alice@example.com'), false);
  assert.ok(redacted.includes('[REDACTED'));
  assert.ok(redacted.includes('<USER_HOME>\\secret'));
  assert.ok(redacted.includes('<REDACTED_EMAIL>'));
});

test('redactSensitive handles multi-subdomain emails, ignores invalid @ tokens, and loadLocalEnv respects existing env', () => {
  const sample = 'contact=dev.ops+ci@mail.sub.example.co.in ping=@handle bad=foo@bar';
  const redacted = redactSensitive(sample);
  assert.equal(redacted.includes('example.co.in'), false);
  assert.ok(redacted.includes('contact=<REDACTED_EMAIL>'));
  assert.ok(redacted.includes('ping=@handle'));
  assert.ok(redacted.includes('bad=foo@bar'));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'powercut-env-'));
  const prevPreset = process.env.POWERCUT_TEST_PRESET;
  const prevLoaded = process.env.POWERCUT_TEST_LOADED;
  try {
    process.env.POWERCUT_TEST_PRESET = 'from-shell';
    delete process.env.POWERCUT_TEST_LOADED;
    fs.writeFileSync(
      path.join(tmpRoot, '.env'),
      '# comment\nPOWERCUT_TEST_PRESET="from-file"\nPOWERCUT_TEST_LOADED=\'quoted-val\'\n',
      'utf8'
    );
    const loaded = loadLocalEnv(tmpRoot);
    assert.equal(loaded.POWERCUT_TEST_LOADED, 'quoted-val');
    assert.equal(process.env.POWERCUT_TEST_PRESET, 'from-shell');
    assert.equal(process.env.POWERCUT_TEST_LOADED, 'quoted-val');
  } finally {
    if (prevPreset === undefined) delete process.env.POWERCUT_TEST_PRESET;
    else process.env.POWERCUT_TEST_PRESET = prevPreset;
    if (prevLoaded === undefined) delete process.env.POWERCUT_TEST_LOADED;
    else process.env.POWERCUT_TEST_LOADED = prevLoaded;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
