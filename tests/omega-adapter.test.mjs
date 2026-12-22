import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getOmegaModelConfig,
  parseOmegaAuthStatus,
  parseOmegaDoctorJson,
  runOmegaAgentTurn
} from '../src/omega-adapter.mjs';

const AUTH_LIST_ALL_FALSE = JSON.stringify({
  ok: true,
  activeProvider: 'future-agi',
  providers: [
    { provider: 'future-agi', connected: false, active: true },
    { provider: 'google', connected: false, active: false }
  ]
});

const AUTH_STATUS_MANUAL_GOOGLE = [
  'omega auth · store: C:\\Users\\Example\\.omega\\connect.json',
  'ToS acknowledged for subscription/OAuth paths: no',
  '',
  '  google: apiKey (manual) secret(google-apiKey:…_PYA)',
  '  not configured (34): anthropic, openai, groq'
].join('\n');

const DOCTOR_JSON_GOOGLE = JSON.stringify({
  protocol: 'omega-doctor-report/v1',
  ok: true,
  checks: [
    {
      id: 'credentials',
      status: 'ok',
      measured: 'key found: google, not checked with google'
    },
    {
      id: 'chat-backend',
      status: 'ok',
      measured: 'backend=google · model=gemini-3.5-flash-lite'
    },
    {
      id: 'backend-vendor',
      status: 'ok',
      measured: 'google → google'
    }
  ]
});

test('detects google + gemini-3.5-flash-lite when omega auth list --json reports connected=false', async () => {
  const cfg = await getOmegaModelConfig({
    env: {
      OMEGA_VENDOR: 'google',
      OMEGA_MODEL: 'gemini-2.5-flash',
      OMEGA_MODEL_API_KEY: ''
    },
    runCli: async (args) => {
      if (args[0] === 'doctor') {
        return { stdout: DOCTOR_JSON_GOOGLE };
      }
      if (args[0] === 'auth' && args[1] === 'status') {
        return { stdout: AUTH_STATUS_MANUAL_GOOGLE };
      }
      if (args[0] === 'auth' && args[1] === 'list') {
        return { stdout: AUTH_LIST_ALL_FALSE };
      }
      throw new Error(`Unexpected CLI args: ${args.join(' ')}`);
    }
  });

  assert.equal(cfg.connected, true);
  assert.equal(cfg.vendor, 'google');
  assert.equal(cfg.model, 'gemini-3.5-flash-lite');
  assert.equal(cfg.source, 'omega-doctor');
});

test('falls back to omega auth status manual apiKey when doctor --json has no credentials check', async () => {
  const cfg = await getOmegaModelConfig({
    env: {},
    runCli: async (args) => {
      if (args[0] === 'doctor') {
        return { stdout: JSON.stringify({ checks: [] }) };
      }
      if (args[0] === 'auth' && args[1] === 'status') {
        return { stdout: AUTH_STATUS_MANUAL_GOOGLE };
      }
      if (args[0] === 'auth' && args[1] === 'list') {
        return { stdout: AUTH_LIST_ALL_FALSE };
      }
      throw new Error(`Unexpected CLI args: ${args.join(' ')}`);
    }
  });

  assert.equal(cfg.connected, true);
  assert.equal(cfg.vendor, 'google');
  assert.equal(cfg.model, 'gemini-3.5-flash-lite');
  assert.equal(cfg.source, 'omega-auth-status');
});

test('runOmegaAgentTurn passes google/gemini-3.5-flash-lite and never falls back to echo on error', async () => {
  const invokedArgs = [];
  const okTurn = await runOmegaAgentTurn({
    specPath: 'agents/crash-auditor.agent.json',
    input: 'Summarize atomic transaction protection.',
    modelConfig: {
      connected: true,
      vendor: 'google',
      model: 'gemini-3.5-flash-lite',
      source: 'omega-doctor'
    },
    runCli: async (args) => {
      invokedArgs.push(args);
      return { stdout: 'Atomic transaction verified.' };
    }
  });

  assert.equal(okTurn.status, 'ok');
  assert.equal(okTurn.vendor, 'google');
  assert.equal(okTurn.model, 'gemini-3.5-flash-lite');
  assert.ok(invokedArgs[0].includes('--backend'));
  assert.ok(invokedArgs[0].includes('google'));
  assert.ok(invokedArgs[0].includes('gemini-3.5-flash-lite'));

  const syntheticSecret = ['AIza', 'SySecretToken1234567890abcdef'].join('');
  const errorTurn = await runOmegaAgentTurn({
    specPath: 'agents/crash-auditor.agent.json',
    input: 'Trigger error redaction check',
    modelConfig: {
      connected: true,
      vendor: 'google',
      model: 'gemini-3.5-flash-lite',
      source: 'omega-doctor'
    },
    runCli: async () => {
      throw new Error(`Request failed with ${syntheticSecret}`);
    }
  });

  assert.equal(errorTurn.status, 'error');
  assert.equal(errorTurn.vendor, 'google');
  assert.equal(errorTurn.model, 'gemini-3.5-flash-lite');
  assert.equal(errorTurn.output.includes(syntheticSecret), false);
  assert.ok(errorTurn.output.includes('[REDACTED_SECRET]'));
});

test('parsers return null cleanly for unconfigured outputs', () => {
  assert.equal(parseOmegaDoctorJson(JSON.stringify({ checks: [{ id: 'credentials', status: 'warn' }] })), null);
  assert.equal(parseOmegaAuthStatus('  not configured (35): anthropic, openai, google'), null);
});
