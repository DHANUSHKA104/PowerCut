import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKFLOW_BOUNDARIES } from '../target-app/processor.mjs';
import { runChaosScenario, verifySandboxRepair } from './chaos-runner.mjs';
import { CheckpointStore, createScenarioEntry } from './checkpoint.mjs';
import { NightShiftLogger } from './logger.mjs';
import { getOmegaModelConfig, runOmegaAgentTurn, validateOmegaSpec } from './omega-adapter.mjs';
import { buildMorningReportMarkdown, writeMorningReport } from './report.mjs';
import { loadLocalEnv, TrackedProcessRegistry } from './safety.mjs';
import { buildScenarioCycle, buildScenarioMatrix } from './scenarios.mjs';
import { fetchSonarStatus } from './sonar-adapter.mjs';
import { detectTirion, runTirionRepair } from './tirion-adapter.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseCliArgs(argv) {
  const [command = 'doctor', ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return { command, flags };
}

/**
 * Sleeps up to ms milliseconds while aborting promptly if the abort signal fires.
 * @param {number} ms
 * @param {AbortSignal} signal
 */
export function sleepAbortable(ms, signal) {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_QUOTA_COOLDOWN_MS = 90 * 60 * 1000;

/**
 * Parses an upstream retry duration (e.g. `"retryDelay": "2446s"` or `retry in 40m46.34s`)
 * into milliseconds using linear non-backtracking lookups.
 * @param {string} text
 * @returns {number | null}
 */
export function parseQuotaRetryDelayMs(text) {
  const raw = String(text ?? '');
  const jsonDelay = /"retryDelay"\s*:\s*"(\d+)s"/i.exec(raw);
  if (jsonDelay) {
    const ms = Number.parseInt(jsonDelay[1], 10) * 1000;
    return ms > 0 ? ms : null;
  }

  const proseMatch = /retry in\s+([0-9hms.]+)/i.exec(raw);
  if (!proseMatch) {
    return null;
  }

  const token = proseMatch[1];
  const hours = /(\d+)h/i.exec(token);
  const minutes = /(\d+)m/i.exec(token);
  const seconds = /(\d+(?:\.\d+)?)s/i.exec(token);
  const totalMs =
    (hours ? Number.parseInt(hours[1], 10) * 3600 * 1000 : 0) +
    (minutes ? Number.parseInt(minutes[1], 10) * 60 * 1000 : 0) +
    (seconds ? Math.ceil(Number.parseFloat(seconds[1]) * 1000) : 0);

  return totalMs > 0 ? totalMs : null;
}

/**
 * Detects HTTP 429 / RESOURCE_EXHAUSTED quota errors from Omega or Tirion output.
 * @param {string} text
 * @returns {{ exhausted: boolean, retryAfterMs: number | null }}
 */
export function detectQuotaExhausted(text) {
  const raw = String(text ?? '');
  const lower = raw.toLowerCase();
  const is429WithQuotaHint =
    /\b429\b/.test(raw) &&
    (lower.includes('quota') || lower.includes('rate') || lower.includes('exceeded'));
  const exhausted =
    lower.includes('resource_exhausted') ||
    lower.includes('terminal_quota') ||
    lower.includes('exceeded your current quota') ||
    is429WithQuotaHint;

  if (!exhausted) {
    return { exhausted: false, retryAfterMs: null };
  }

  return {
    exhausted: true,
    retryAfterMs: parseQuotaRetryDelayMs(raw)
  };
}

/**
 * Computes bounded cooldown sleep duration for a quota circuit-breaker trip.
 * Respects explicit retryDelay when available, otherwise uses exponential backoff,
 * and never sleeps past deadlineMs.
 * @param {object} options
 * @returns {{ waitMs: number, exhaustedDeadline: boolean }}
 */
export function computeQuotaWaitMs({
  retryAfterMs,
  consecutiveHits,
  baseCooldownMs = DEFAULT_QUOTA_COOLDOWN_MS,
  maxCooldownMs = MAX_QUOTA_COOLDOWN_MS,
  deadlineMs = null,
  nowMs = Date.now()
}) {
  if (deadlineMs && nowMs >= deadlineMs) {
    return { waitMs: 0, exhaustedDeadline: true };
  }

  const rawWaitMs =
    retryAfterMs && retryAfterMs > 0
      ? Math.min(maxCooldownMs, retryAfterMs + 5000)
      : Math.min(maxCooldownMs, baseCooldownMs * 2 ** Math.max(0, consecutiveHits - 1));

  const waitMs = deadlineMs ? Math.min(rawWaitMs, Math.max(0, deadlineMs - nowMs)) : rawWaitMs;
  return { waitMs, exhaustedDeadline: waitMs <= 0 && Boolean(deadlineMs) };
}

/**
 * Advances checkpoint index past any scenarios already marked done so restarts
 * never repeat completed work.
 * @param {object} state
 * @returns {number}
 */
export function advanceToNextPendingIndex(state) {
  let idx = Math.max(0, state.currentIndex ?? 0);
  while (idx < state.scenarios.length && state.scenarios[idx].status === 'done') {
    idx += 1;
  }
  state.currentIndex = idx;
  return idx;
}

export async function runDoctor(deps = {}) {
  const rootDir = deps.rootDir ?? ROOT_DIR;
  const validateSpec = deps.validateSpec ?? validateOmegaSpec;
  const getModelConfig = deps.getModelConfig ?? getOmegaModelConfig;
  const detectTirionFn = deps.detectTirionFn ?? detectTirion;
  const fetchSonar = deps.fetchSonar ?? fetchSonarStatus;

  const [omegaValid, omegaConfig, tirionInfo, sonarStatus] = await Promise.all([
    validateSpec(path.join(rootDir, 'omega.agent.json')),
    getModelConfig(),
    detectTirionFn(),
    fetchSonar()
  ]);

  const summary = {
    workspace: 'isolated-powercut-root',
    nodeVersion: process.version,
    omegaSpecValid: omegaValid.ok,
    omegaModelConnected: omegaConfig.connected,
    omegaVendor: omegaConfig.vendor,
    omegaModel: omegaConfig.model,
    tirionInstalled: tirionInfo.installed,
    sonarConfigured: sonarStatus.configured,
    sonarQualityGate: sonarStatus.qualityGate
  };

  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

export async function executeRun(flags, deps = {}) {
  const rootDir = deps.rootDir ?? ROOT_DIR;
  const runChaos = deps.runChaos ?? runChaosScenario;
  const verifyRepair = deps.verifyRepair ?? verifySandboxRepair;
  const runOmegaTurn = deps.runOmegaTurn ?? runOmegaAgentTurn;
  const runTirion = deps.runTirion ?? runTirionRepair;
  const fetchSonar = deps.fetchSonar ?? fetchSonarStatus;
  const detectTirionFn = deps.detectTirionFn ?? detectTirion;
  const getModelConfig = deps.getModelConfig ?? getOmegaModelConfig;
  const registerSignals = deps.registerSignals ?? true;
  const sleepFn = deps.sleepFn ?? sleepAbortable;

  const mode = String(flags.mode || process.env.POWERCUT_MODE || 'audit');
  const resume = Boolean(flags.resume);
  const cycleDelayMs = Math.max(
    0,
    Number.parseInt(String(flags['delay-ms'] ?? process.env.POWERCUT_CYCLE_DELAY_MS ?? '0'), 10)
  );
  const baseCooldownMs = Math.max(
    10,
    Number.parseInt(
      String(
        deps.quotaCooldownMs ??
          flags['quota-cooldown-ms'] ??
          process.env.POWERCUT_QUOTA_COOLDOWN_MS ??
          String(DEFAULT_QUOTA_COOLDOWN_MS)
      ),
      10
    )
  );
  const maxScenarios = flags.limit ? Number.parseInt(String(flags.limit), 10) : Infinity;

  const logger = new NightShiftLogger(rootDir);
  const store = new CheckpointStore(rootDir);
  const registry = new TrackedProcessRegistry();
  const shutdownController = new AbortController();

  let shuttingDown = false;
  const handleShutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    shutdownController.abort();
    logger.log(
      'system',
      `process interrupted (${signal}); saving exact state and cleaning tracked workers`
    );
    registry.killAllTracked();
    process.exitCode = 130;
  };
  if (registerSignals) {
    process.on('SIGINT', () => handleShutdown('SIGINT'));
    process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  }

  let state;
  if (resume && store.exists()) {
    state = store.load();
    state.resumptions = (state.resumptions ?? 0) + 1;
    state.status = 'running';
    advanceToNextPendingIndex(state);
    store.save(state);
    logger.log(
      'system',
      `resumed from checkpoint at scenario ${state.currentIndex + 1} of ${state.scenarios.length} (step=${state.currentStep})`
    );
  } else {
    const initialHours = Number.parseFloat(
      String(flags.hours ?? process.env.POWERCUT_TARGET_HOURS ?? '0')
    );
    const initialCycles = initialHours > 0 ? 6 : 1;
    const scenarios = buildScenarioMatrix({ cycles: initialCycles });
    state = store.createRun({ mode, targetHours: initialHours, scenarios });
    logger.log(
      'system',
      `started new night-shift runId=${state.runId} mode=${mode} targetHours=${initialHours} scenarios=${state.scenarios.length}`
    );
  }

  const targetHours =
    flags.hours !== undefined
      ? Number.parseFloat(String(flags.hours))
      : Number(state.targetHours ?? 0);

  const [initialSonar, tirionInfo, omegaConfig] = await Promise.all([
    fetchSonar(),
    detectTirionFn(),
    getModelConfig()
  ]);
  let latestSonar = initialSonar;
  logger.log('sonarqube', `startup check: ${latestSonar.detail}`);

  const deadlineMs =
    targetHours > 0 ? new Date(state.startedAt).getTime() + targetHours * 3600 * 1000 : null;

  let consecutiveQuotaHits = 0;

  async function pauseForQuota({ source, quotaInfo, rollback = null }) {
    consecutiveQuotaHits += 1;
    if (rollback) {
      const { target, killedAtBoundary, hadInconsistency, countedRepairAttempt } = rollback;
      target.status = 'pending';
      target.attempts = Math.max(0, (target.attempts ?? 1) - 1);
      target.crashDetected = false;
      target.invariantsBroken = [];
      state.totals.executed = Math.max(0, (state.totals.executed ?? 1) - 1);
      if (killedAtBoundary) {
        state.totals.crashesInjected = Math.max(0, (state.totals.crashesInjected ?? 1) - 1);
      }
      if (hadInconsistency) {
        state.totals.inconsistenciesFound = Math.max(
          0,
          (state.totals.inconsistenciesFound ?? 1) - 1
        );
      }
      if (countedRepairAttempt) {
        state.totals.repairsAttempted = Math.max(0, (state.totals.repairsAttempted ?? 1) - 1);
      }
    }
    state.currentStep = 'quota_cooldown';
    store.save(state);

    const { waitMs, exhaustedDeadline } = computeQuotaWaitMs({
      retryAfterMs: quotaInfo.retryAfterMs,
      consecutiveHits: consecutiveQuotaHits,
      baseCooldownMs,
      deadlineMs
    });

    if (exhaustedDeadline || waitMs <= 0) {
      logger.log(
        'system',
        `429 RESOURCE_EXHAUSTED from ${source}; target deadline reached so ending cooldown cleanly`
      );
      return false;
    }

    logger.log(
      'system',
      `429 RESOURCE_EXHAUSTED from ${source}; circuit breaker pausing ${Math.ceil(waitMs / 1000)}s (hit #${consecutiveQuotaHits})`
    );
    await sleepFn(waitMs, shutdownController.signal);
    return !shuttingDown;
  }

  while (mode === 'full' && !state.faultMapSummary && !shuttingDown) {
    if (deadlineMs && Date.now() >= deadlineMs) {
      break;
    }
    state.currentStep = 'omega_fault_map';
    store.save(state);
    const mapTurn = await runOmegaTurn({
      specPath: path.join(rootDir, 'agents', 'fault-mapper.agent.json'),
      input: `Map crash injection priority for workflow boundaries: ${WORKFLOW_BOUNDARIES.join(' -> ')}`,
      modelConfig: omegaConfig
    });
    const mapQuota = detectQuotaExhausted(mapTurn.output);
    if (mapQuota.exhausted) {
      logger.log('omega-mapper', `fault map status=${mapTurn.status} model=${mapTurn.model}`);
      const shouldContinue = await pauseForQuota({ source: 'omega-mapper', quotaInfo: mapQuota });
      if (!shouldContinue) {
        break;
      }
      continue;
    }
    consecutiveQuotaHits = 0;
    state.faultMapSummary = mapTurn.output.slice(0, 400);
    store.save(state);
    logger.log('omega-mapper', `fault map status=${mapTurn.status} model=${mapTurn.model}`);
  }

  let processedThisBoot = 0;

  while (!shuttingDown) {
    if (processedThisBoot >= maxScenarios) {
      logger.log(
        'system',
        `paused after limit=${maxScenarios} scenario(s); checkpoint saved at index ${state.currentIndex}`
      );
      break;
    }

    if (deadlineMs && Date.now() >= deadlineMs) {
      logger.log('system', `target duration reached (${targetHours}h); wrapping up night shift`);
      break;
    }

    advanceToNextPendingIndex(state);

    if (state.currentIndex >= state.scenarios.length) {
      if (deadlineMs && Date.now() < deadlineMs) {
        const nextCycle = (state.cyclesGenerated ?? 1) + 1;
        const added = buildScenarioCycle(nextCycle);
        const startIdx = state.scenarios.length;
        for (let i = 0; i < added.length; i += 1) {
          state.scenarios.push(createScenarioEntry(added[i], startIdx + i));
        }
        state.cyclesGenerated = nextCycle;
        store.save(state);
        logger.log(
          'system',
          `appended cycle ${nextCycle} (+${added.length} scenarios) to sustain ${targetHours}h shift`
        );
      } else {
        break;
      }
    }

    const scenario = state.scenarios[state.currentIndex];
    scenario.status = 'in_progress';
    scenario.attempts += 1;
    state.currentStep = 'chaos_inject';
    store.save(state);

    const engineMode = flags.engine === 'atomic' ? 'atomic' : 'stepwise';
    const chaosResult = await runChaos({
      rootDir,
      scenario,
      engineMode,
      registry
    });

    state.totals.executed += 1;
    if (chaosResult.crashRun.killedAtBoundary) {
      state.totals.crashesInjected += 1;
    }

    scenario.crashDetected = chaosResult.crashRun.killedAtBoundary;
    scenario.invariantsBroken = chaosResult.audit.violations;

    let pendingSonarQuota = { exhausted: false, retryAfterMs: null };
    if (!chaosResult.audit.consistent) {
      state.totals.inconsistenciesFound += 1;
      logger.log(
        'chaos',
        `${scenario.id} | SIGKILL after ${scenario.faultPoint} exposed ${chaosResult.audit.violations.map((v) => v.code).join(', ')}`
      );

      if (mode === 'full') {
        state.currentStep = 'omega_analyze';
        store.save(state);
        const omegaTurn = await runOmegaTurn({
          specPath: path.join(rootDir, 'agents', 'crash-auditor.agent.json'),
          input: `Analyze crash scenario ${scenario.id} (faultPoint=${scenario.faultPoint}, variant=${scenario.variant}) with SQLite violations: ${JSON.stringify(chaosResult.audit.violations)}`,
          modelConfig: omegaConfig
        });
        logger.log('omega-auditor', `${scenario.id} | status=${omegaTurn.status} model=${omegaTurn.model}`);

        const auditorQuota = detectQuotaExhausted(omegaTurn.output);
        if (auditorQuota.exhausted) {
          const shouldContinue = await pauseForQuota({
            source: 'omega-auditor',
            quotaInfo: auditorQuota,
            rollback: {
              target: scenario,
              killedAtBoundary: chaosResult.crashRun.killedAtBoundary,
              hadInconsistency: true,
              countedRepairAttempt: false
            }
          });
          if (!shouldContinue) {
            break;
          }
          continue;
        }
        consecutiveQuotaHits = 0;

        state.currentStep = 'tirion_repair';
        state.totals.repairsAttempted += 1;
        store.save(state);

        const repair = await runTirion({
          rootDir,
          sandboxDir: chaosResult.sandboxDir,
          scenario,
          violations: chaosResult.audit.violations,
          diagnosis: omegaTurn.output.slice(0, 600),
          sonarIssues: latestSonar.issues
        });

        const tirionQuota =
          repair.status === 'repair_failed'
            ? detectQuotaExhausted(repair.output)
            : { exhausted: false, retryAfterMs: null };
        if (tirionQuota.exhausted) {
          logger.log('tirion', `${scenario.id} | status=${repair.status}`);
          const shouldContinue = await pauseForQuota({
            source: 'tirion',
            quotaInfo: tirionQuota,
            rollback: {
              target: scenario,
              killedAtBoundary: chaosResult.crashRun.killedAtBoundary,
              hadInconsistency: true,
              countedRepairAttempt: true
            }
          });
          if (!shouldContinue) {
            break;
          }
          continue;
        }
        consecutiveQuotaHits = 0;

        scenario.filesChanged = repair.filesChanged;
        scenario.notes.push(repair.output.slice(0, 240));

        if (repair.status === 'repaired') {
          state.totals.repairsSucceeded += 1;
          state.currentStep = 'post_repair_verify';
          store.save(state);

          const verification = await verifyRepair({
            sandboxDir: chaosResult.sandboxDir,
            scenario,
            engineMode,
            registry
          });
          scenario.regressionTestStatus = verification.testsPassed ? 'passed' : 'failed';
          if (verification.verified) {
            scenario.repairStatus = 'repaired_verified';
            state.totals.repairsVerified = (state.totals.repairsVerified ?? 0) + 1;
            logger.log(
              'verifier',
              `${scenario.id} | post-repair SIGKILL + tests verified (${repair.filesChanged.join(', ')})`
            );
          } else {
            scenario.repairStatus = 'repair_unverified';
            logger.log(
              'verifier',
              `${scenario.id} | post-repair check failed: remaining=${verification.audit.violations.map((v) => v.code).join(',') || 'none'} testsPassed=${verification.testsPassed}`
            );
          }
        } else {
          scenario.repairStatus = repair.status;
        }
        logger.log('tirion', `${scenario.id} | status=${scenario.repairStatus}`);

        if ((state.totals.executed % 5 === 0 || latestSonar.issues.length > 0) && !shuttingDown) {
          state.currentStep = 'sonar_verify';
          store.save(state);
          latestSonar = await fetchSonar();
          scenario.sonarStatus = latestSonar.qualityGate;
          if (latestSonar.configured) {
            const sonarTurn = await runOmegaTurn({
              specPath: path.join(rootDir, 'agents', 'sonar-verifier.agent.json'),
              input: `Evaluate SonarQube status=${latestSonar.qualityGate} detail="${latestSonar.detail}" issues=${JSON.stringify(latestSonar.issues.slice(0, 5))}`,
              modelConfig: omegaConfig
            });
            logger.log('sonar-verifier', `${scenario.id} | gate=${latestSonar.qualityGate} omega=${sonarTurn.status}`);
            pendingSonarQuota = detectQuotaExhausted(sonarTurn.output);
            if (!pendingSonarQuota.exhausted) {
              consecutiveQuotaHits = 0;
            }
          } else {
            logger.log('sonarqube', `${scenario.id} | ${latestSonar.detail}`);
          }
        }
      } else {
        scenario.repairStatus = 'audit_only_skipped';
      }
    } else {
      scenario.repairStatus = 'not_needed_atomic';
      state.totals.hardenedVerified += 1;
      logger.log('verifier', `${scenario.id} | atomic check passed with 0 invariant violations`);
    }

    scenario.status = 'done';
    state.currentIndex += 1;
    state.currentStep = 'scenario_complete';
    store.save(state);
    processedThisBoot += 1;

    if (pendingSonarQuota.exhausted && !shuttingDown && processedThisBoot < maxScenarios) {
      const shouldContinue = await pauseForQuota({
        source: 'sonar-verifier',
        quotaInfo: pendingSonarQuota
      });
      if (!shouldContinue) {
        break;
      }
      continue;
    }

    if (cycleDelayMs > 0 && !shuttingDown && processedThisBoot < maxScenarios) {
      const remainingMs = deadlineMs ? Math.max(0, deadlineMs - Date.now()) : cycleDelayMs;
      const waitMs = Math.min(cycleDelayMs, remainingMs);
      if (waitMs > 0) {
        await sleepFn(waitMs, shutdownController.signal);
      }
    }
  }

  const finishedByDeadline = Boolean(deadlineMs && Date.now() >= deadlineMs);
  const finishedFiniteList = !deadlineMs && state.currentIndex >= state.scenarios.length;
  state.status = !shuttingDown && (finishedByDeadline || finishedFiniteList) ? 'completed' : 'paused';
  store.save(state);

  latestSonar = await fetchSonar();
  const reportMd = buildMorningReportMarkdown({
    runState: state,
    sonarStatus: latestSonar,
    tirionInfo,
    omegaConfig
  });
  const reportPath = writeMorningReport(rootDir, reportMd);
  logger.log('report', `morning report generated (${path.basename(reportPath)})`);
  return { state, reportPath };
}

export async function generateReportOnly(deps = {}) {
  const rootDir = deps.rootDir ?? ROOT_DIR;
  const fetchSonar = deps.fetchSonar ?? fetchSonarStatus;
  const detectTirionFn = deps.detectTirionFn ?? detectTirion;
  const getModelConfig = deps.getModelConfig ?? getOmegaModelConfig;

  const store = new CheckpointStore(rootDir);
  if (!store.exists()) {
    console.error('No checkpoint found at state/checkpoint.json. Run a shift first.');
    process.exitCode = 1;
    return null;
  }
  const [sonarStatus, tirionInfo, omegaConfig] = await Promise.all([
    fetchSonar(),
    detectTirionFn(),
    getModelConfig()
  ]);
  const runState = store.load();
  const markdown = buildMorningReportMarkdown({
    runState,
    sonarStatus,
    tirionInfo,
    omegaConfig
  });
  const reportPath = writeMorningReport(rootDir, markdown);
  console.log(`Updated report: ${reportPath}`);
  return reportPath;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  loadLocalEnv(ROOT_DIR);
  const { command, flags } = parseCliArgs(process.argv.slice(2));

  if (command === 'doctor') {
    await runDoctor();
  } else if (command === 'run') {
    await executeRun(flags);
  } else if (command === 'report') {
    await generateReportOnly();
  } else {
    console.error(`Unknown command: ${command}. Expected doctor | run | report.`);
    process.exitCode = 2;
  }
}
