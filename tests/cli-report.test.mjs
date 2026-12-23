import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeQuotaWaitMs,
  detectQuotaExhausted,
  executeRun,
  generateReportOnly,
  parseCliArgs,
  parseQuotaRetryDelayMs,
  runDoctor
} from '../src/cli.mjs';
import { buildMorningReportMarkdown } from '../src/report.mjs';

test('parseCliArgs parses value flags and boolean flags', () => {
  const parsed = parseCliArgs(['run', '--mode', 'full', '--resume', '--hours', '6']);
  assert.equal(parsed.command, 'run');
  assert.equal(parsed.flags.mode, 'full');
  assert.equal(parsed.flags.resume, true);
  assert.equal(parsed.flags.hours, '6');
});

test('runDoctor and generateReportOnly handle configured and missing states cleanly', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cli-doc-'));
  try {
    const doc = await runDoctor({
      rootDir: tmpRoot,
      validateSpec: async () => ({ ok: true, raw: '{}' }),
      getModelConfig: async () => ({
        connected: true,
        vendor: 'google',
        model: 'gemini-3.5-flash-lite',
        source: 'omega-doctor'
      }),
      detectTirionFn: async () => ({ installed: true, path: '/bin/tirion' }),
      fetchSonar: async () => ({
        configured: true,
        qualityGate: 'OK',
        issues: [],
        detail: 'Quality Gate: OK, open issues: 0'
      })
    });
    assert.equal(doc.omegaSpecValid, true);
    assert.equal(doc.omegaModelConnected, true);
    assert.equal(doc.sonarQualityGate, 'OK');

    const prevExit = process.exitCode;
    const missing = await generateReportOnly({ rootDir: tmpRoot });
    assert.equal(missing, null);
    process.exitCode = prevExit ?? 0;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('executeRun orchestrates full multi-agent workflow across repaired_verified, repair_unverified, atomic, and sonar_verify', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cli-full-'));
  fs.mkdirSync(path.join(tmpRoot, 'agents'), { recursive: true });
  const omegaCalls = [];
  let chaosCall = 0;

  try {
    const { state, reportPath } = await executeRun(
      { mode: 'full', limit: '3', 'delay-ms': '0' },
      {
        rootDir: tmpRoot,
        registerSignals: false,
        fetchSonar: async () => ({
          configured: true,
          qualityGate: 'OK',
          issues: [
            {
              key: 'I1',
              rule: 'javascript:S4036',
              severity: 'MINOR',
              type: 'VULNERABILITY',
              component: 'src/chaos-runner.mjs',
              line: 29,
              message: 'Check PATH'
            }
          ],
          measures: { bugs: '0', vulnerabilities: '1', code_smells: '0', security_hotspots: '0', coverage: '85.0' },
          detail: 'Quality Gate: OK, open issues: 1'
        }),
        detectTirionFn: async () => ({ installed: true, path: '/mock/tirion' }),
        getModelConfig: async () => ({
          connected: true,
          vendor: 'google',
          model: 'gemini-3.5-flash-lite',
          source: 'omega-doctor'
        }),
        runOmegaTurn: async (opts) => {
          omegaCalls.push(path.basename(opts.specPath));
          return {
            status: 'ok',
            vendor: 'google',
            model: 'gemini-3.5-flash-lite',
            output: 'Diagnosis ok'
          };
        },
        runChaos: async ({ scenario }) => {
          chaosCall += 1;
          if (chaosCall === 3) {
            return {
              sandboxDir: path.join(tmpRoot, '.powercut-sandbox', scenario.id),
              crashRun: { killedAtBoundary: true },
              audit: { consistent: true, violations: [] }
            };
          }
          return {
            sandboxDir: path.join(tmpRoot, '.powercut-sandbox', scenario.id),
            crashRun: { killedAtBoundary: true },
            audit: {
              consistent: false,
              violations: [{ code: 'STALE_LOCK_LEFT', detail: 'lock left' }]
            }
          };
        },
        runTirion: async () => ({
          status: 'repaired',
          filesChanged: ['processor.mjs', 'repair.test.mjs'],
          output: 'Updated processor.mjs'
        }),
        verifyRepair: async () => {
          if (chaosCall === 1) {
            return {
              verified: true,
              testsPassed: true,
              audit: { consistent: true, violations: [] }
            };
          }
          return {
            verified: false,
            testsPassed: false,
            audit: { consistent: false, violations: [{ code: 'STALE_LOCK_LEFT', detail: 'still locked' }] }
          };
        }
      }
    );

    assert.equal(state.totals.executed, 3);
    assert.equal(state.totals.repairsVerified, 1);
    assert.equal(state.totals.hardenedVerified, 1);
    assert.equal(state.scenarios[0].repairStatus, 'repaired_verified');
    assert.equal(state.scenarios[1].repairStatus, 'repair_unverified');
    assert.equal(state.scenarios[2].repairStatus, 'not_needed_atomic');
    assert.ok(omegaCalls.includes('fault-mapper.agent.json'));
    assert.ok(omegaCalls.includes('crash-auditor.agent.json'));
    assert.ok(omegaCalls.includes('sonar-verifier.agent.json'));
    assert.equal(fs.existsSync(reportPath), true);

    const regenerated = await generateReportOnly({
      rootDir: tmpRoot,
      fetchSonar: async () => ({
        configured: true,
        qualityGate: 'OK',
        issues: [],
        measures: { bugs: '0', vulnerabilities: '0', code_smells: '0', security_hotspots: '0', coverage: '88.0' },
        detail: 'Quality Gate: OK, open issues: 0'
      }),
      detectTirionFn: async () => ({ installed: true, path: '/mock/tirion' }),
      getModelConfig: async () => ({
        connected: true,
        vendor: 'google',
        model: 'gemini-3.5-flash-lite',
        source: 'omega-doctor'
      })
    });
    assert.equal(regenerated, reportPath);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('executeRun dynamically extends cycles before deadline and stops when deadline expires', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cli-hours-'));
  try {
    // Use tiny positive hours (~1.5s) and finite limit on a resumed state at index 10 to trigger cycle append.
    const seedState = await executeRun(
      { mode: 'audit', limit: '10', 'delay-ms': '0' },
      {
        rootDir: tmpRoot,
        registerSignals: false,
        fetchSonar: async () => ({ configured: false, qualityGate: 'NOT_CONFIGURED', issues: [], detail: 'not configured' }),
        detectTirionFn: async () => ({ installed: false, path: null }),
        getModelConfig: async () => ({ connected: false, vendor: 'echo', model: 'echo', source: 'unconfigured' }),
        runChaos: async ({ scenario }) => ({
          sandboxDir: path.join(tmpRoot, '.powercut-sandbox', scenario.id),
          crashRun: { killedAtBoundary: true },
          audit: { consistent: true, violations: [] }
        })
      }
    );
    assert.equal(seedState.state.currentIndex, 10);

    const extended = await executeRun(
      { mode: 'audit', resume: true, hours: '0.01', limit: '1', 'delay-ms': '0' },
      {
        rootDir: tmpRoot,
        registerSignals: false,
        fetchSonar: async () => ({ configured: false, qualityGate: 'NOT_CONFIGURED', issues: [], detail: 'not configured' }),
        detectTirionFn: async () => ({ installed: false, path: null }),
        getModelConfig: async () => ({ connected: false, vendor: 'echo', model: 'echo', source: 'unconfigured' }),
        runChaos: async ({ scenario }) => ({
          sandboxDir: path.join(tmpRoot, '.powercut-sandbox', scenario.id),
          crashRun: { killedAtBoundary: true },
          audit: { consistent: true, violations: [] }
        })
      }
    );
    assert.equal(extended.state.cyclesGenerated, 2);
    assert.equal(extended.state.scenarios.length, 20);
    assert.equal(extended.state.totals.executed, 11);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('buildMorningReportMarkdown renders SonarQube measures and truncates beyond 40 scenarios', () => {
  const scenarios = Array.from({ length: 45 }, (_, i) => ({
    id: `s-${i + 1}`,
    faultPoint: 'debit_wallet',
    status: 'done',
    crashDetected: true,
    invariantsBroken: [],
    repairStatus: 'repaired_verified',
    notes: []
  }));
  const md = buildMorningReportMarkdown({
    runState: {
      runId: 'pc-test',
      mode: 'full',
      status: 'completed',
      startedAt: '2026-12-23T00:00:00.000Z',
      lastUpdatedAt: '2026-12-23T06:00:00.000Z',
      resumptions: 1,
      scenarios,
      totals: { crashesInjected: 45 }
    },
    sonarStatus: {
      configured: true,
      qualityGate: 'OK',
      detail: 'Quality Gate: OK, open issues: 0',
      measures: { bugs: '0', vulnerabilities: '0', security_hotspots: '0', code_smells: '0', coverage: '84.0' }
    },
    tirionInfo: { installed: true },
    omegaConfig: { connected: true, vendor: 'google', model: 'gemini-3.5-flash-lite', source: 'omega-doctor' }
  });

  assert.ok(md.includes('## SonarQube Main-Branch Metrics'));
  assert.ok(md.includes('Coverage: `84.0%`'));
  assert.ok(md.includes('5 additional executed scenarios omitted'));
  assert.ok(md.includes('SonarQube Quality Gate passed'));
});

test('detectQuotaExhausted and computeQuotaWaitMs parse real 429 payloads and cap by deadline', () => {
  const googlePayload =
    'Model provider gemini-3.5-flash-lite failed: 429 {"error":{"status":"RESOURCE_EXHAUSTED","message":"Please retry in 40m46.34s."},"retryDelay":"2446s"}';
  const detected = detectQuotaExhausted(googlePayload);
  assert.equal(detected.exhausted, true);
  assert.equal(detected.retryAfterMs, 2446000);

  assert.equal(parseQuotaRetryDelayMs('Please retry in 1h2m3.5s'), 3723500);
  assert.equal(detectQuotaExhausted('Google rejected request (terminal_quota)').exhausted, true);
  assert.equal(
    detectQuotaExhausted('stream ended before a finish_reason or [DONE]').exhausted,
    false
  );

  const backoff1 = computeQuotaWaitMs({
    retryAfterMs: null,
    consecutiveHits: 1,
    baseCooldownMs: 1000,
    maxCooldownMs: 10000
  });
  assert.equal(backoff1.waitMs, 1000);
  assert.equal(backoff1.exhaustedDeadline, false);

  const backoff2 = computeQuotaWaitMs({
    retryAfterMs: null,
    consecutiveHits: 3,
    baseCooldownMs: 1000,
    maxCooldownMs: 10000
  });
  assert.equal(backoff2.waitMs, 4000);

  const capped = computeQuotaWaitMs({
    retryAfterMs: 60000,
    consecutiveHits: 1,
    deadlineMs: 10500,
    nowMs: 10000
  });
  assert.equal(capped.waitMs, 500);
  assert.equal(capped.exhaustedDeadline, false);

  const expired = computeQuotaWaitMs({
    retryAfterMs: 60000,
    consecutiveHits: 1,
    deadlineMs: 9000,
    nowMs: 10000
  });
  assert.equal(expired.exhaustedDeadline, true);
});

test('executeRun 429 circuit breaker pauses across mapper, auditor, tirion, and sonar without wasting scenarios', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cli-429-'));
  fs.mkdirSync(path.join(tmpRoot, 'agents'), { recursive: true });
  const sleeps = [];
  let mapperAttempt = 0;
  let auditorAttempt = 0;
  let tirionAttempt = 0;
  let sonarAttempt = 0;
  let chaosCount = 0;

  try {
    const { state } = await executeRun(
      { mode: 'full', limit: '2', 'delay-ms': '50' },
      {
        rootDir: tmpRoot,
        registerSignals: false,
        quotaCooldownMs: 25,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
        fetchSonar: async () => ({
          configured: true,
          qualityGate: 'OK',
          issues: [{ key: 'I1', rule: 'r', severity: 'MINOR', type: 'BUG', message: 'msg' }],
          detail: 'Quality Gate: OK, open issues: 1'
        }),
        detectTirionFn: async () => ({ installed: true, path: '/mock/tirion' }),
        getModelConfig: async () => ({
          connected: true,
          vendor: 'google',
          model: 'gemini-3.5-flash-lite',
          source: 'omega-doctor'
        }),
        runOmegaTurn: async (opts) => {
          const spec = path.basename(opts.specPath);
          if (spec === 'fault-mapper.agent.json') {
            mapperAttempt += 1;
            if (mapperAttempt === 1) {
              return { status: 'error', vendor: 'google', model: 'gemini-3.5-flash-lite', output: '429 RESOURCE_EXHAUSTED "retryDelay": "1s"' };
            }
            return { status: 'ok', vendor: 'google', model: 'gemini-3.5-flash-lite', output: 'Mapped boundaries' };
          }
          if (spec === 'crash-auditor.agent.json') {
            auditorAttempt += 1;
            if (auditorAttempt === 1) {
              return { status: 'error', vendor: 'google', model: 'gemini-3.5-flash-lite', output: '429 quota exceeded' };
            }
            return { status: 'ok', vendor: 'google', model: 'gemini-3.5-flash-lite', output: 'Auditor ok' };
          }
          sonarAttempt += 1;
          if (sonarAttempt === 1) {
            return { status: 'error', vendor: 'google', model: 'gemini-3.5-flash-lite', output: 'RESOURCE_EXHAUSTED' };
          }
          return { status: 'ok', vendor: 'google', model: 'gemini-3.5-flash-lite', output: 'Sonar ok' };
        },
        runChaos: async ({ scenario }) => {
          chaosCount += 1;
          return {
            sandboxDir: path.join(tmpRoot, '.powercut-sandbox', scenario.id),
            crashRun: { killedAtBoundary: true },
            audit: { consistent: false, violations: [{ code: 'STALE_LOCK_LEFT', detail: 'lock' }] }
          };
        },
        runTirion: async () => {
          tirionAttempt += 1;
          if (tirionAttempt === 1) {
            return { status: 'repair_failed', filesChanged: [], output: 'provider failed: terminal_quota' };
          }
          return { status: 'repaired', filesChanged: ['processor.mjs'], output: 'Patched' };
        },
        verifyRepair: async () => ({
          verified: true,
          testsPassed: true,
          audit: { consistent: true, violations: [] }
        })
      }
    );

    assert.equal(mapperAttempt, 2);
    assert.equal(state.faultMapSummary, 'Mapped boundaries');
    // Scenario 0 had 1 auditor 429 (did NOT call Tirion), 1 Tirion 429 (retried), then succeeded; scenario 1 succeeded cleanly.
    assert.equal(auditorAttempt, 4);
    assert.equal(tirionAttempt, 3);
    assert.equal(chaosCount, 4);
    assert.equal(state.totals.executed, 2);
    assert.equal(state.totals.repairsAttempted, 2);
    assert.equal(state.totals.repairsVerified, 2);
    assert.equal(state.scenarios[0].status, 'done');
    assert.equal(state.scenarios[0].repairStatus, 'repaired_verified');
    assert.equal(state.scenarios[1].status, 'done');
    assert.equal(state.scenarios[1].repairStatus, 'repaired_verified');
    // 4 quota sleeps (mapper, auditor, tirion, sonar) + 0 cycleDelay sleep on scenario 0 after sonar quota cooldown (already cooled down) + 0 after limit=2.
    assert.equal(sleeps.length, 4);
    assert.equal(sleeps[0], 6000);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
