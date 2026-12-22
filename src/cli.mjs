import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChaosScenario } from './chaos-runner.mjs';
import { CheckpointStore } from './checkpoint.mjs';
import { NightShiftLogger } from './logger.mjs';
import { getOmegaModelConfig, runOmegaAgentTurn, validateOmegaSpec } from './omega-adapter.mjs';
import { buildMorningReportMarkdown, writeMorningReport } from './report.mjs';
import { loadLocalEnv, TrackedProcessRegistry } from './safety.mjs';
import { buildScenarioMatrix } from './scenarios.mjs';
import { fetchSonarStatus } from './sonar-adapter.mjs';
import { detectTirion, runTirionRepair } from './tirion-adapter.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseCliArgs(argv) {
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runDoctor() {
  const [omegaValid, omegaConfig, tirionInfo, sonarStatus] = await Promise.all([
    validateOmegaSpec(path.join(ROOT_DIR, 'omega.agent.json')),
    getOmegaModelConfig(),
    detectTirion(),
    fetchSonarStatus()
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
}

async function executeRun(flags) {
  const mode = String(flags.mode || process.env.POWERCUT_MODE || 'audit');
  const resume = Boolean(flags.resume);
  const targetHours = Number.parseFloat(
    String(flags.hours ?? process.env.POWERCUT_TARGET_HOURS ?? '0')
  );
  const cycleDelayMs = Number.parseInt(
    String(flags['delay-ms'] ?? process.env.POWERCUT_CYCLE_DELAY_MS ?? '0'),
    10
  );
  const maxScenarios = flags.limit ? Number.parseInt(String(flags.limit), 10) : Infinity;

  const logger = new NightShiftLogger(ROOT_DIR);
  const store = new CheckpointStore(ROOT_DIR);
  const registry = new TrackedProcessRegistry();

  let shuttingDown = false;
  const handleShutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.log('system', `process interrupted (${signal}); saving exact state and cleaning tracked workers`);
    registry.killAllTracked();
    process.exitCode = 130;
  };
  process.on('SIGINT', () => handleShutdown('SIGINT'));
  process.on('SIGTERM', () => handleShutdown('SIGTERM'));

  let state;
  if (resume && store.exists()) {
    state = store.load();
    state.resumptions = (state.resumptions ?? 0) + 1;
    state.status = 'running';
    store.save(state);
    logger.log(
      'system',
      `resumed from checkpoint at scenario ${state.currentIndex + 1} of ${state.scenarios.length} (step=${state.currentStep})`
    );
  } else {
    const cycles = targetHours > 0 ? Math.max(2, Math.ceil(targetHours * 12)) : 1;
    const scenarios = buildScenarioMatrix({ cycles });
    state = store.createRun({ mode, targetHours, scenarios });
    logger.log(
      'system',
      `started new night-shift runId=${state.runId} mode=${mode} scenarios=${state.scenarios.length}`
    );
  }

  const [sonarStatus, tirionInfo, omegaConfig] = await Promise.all([
    fetchSonarStatus(),
    detectTirion(),
    getOmegaModelConfig()
  ]);
  logger.log('sonarqube', `startup check: ${sonarStatus.detail}`);

  const deadlineMs =
    targetHours > 0 ? new Date(state.startedAt).getTime() + targetHours * 3600 * 1000 : null;

  let processedThisBoot = 0;

  while (state.currentIndex < state.scenarios.length && !shuttingDown) {
    if (processedThisBoot >= maxScenarios) {
      logger.log('system', `paused after limit=${maxScenarios} scenario(s); checkpoint saved at index ${state.currentIndex}`);
      break;
    }
    if (deadlineMs && Date.now() >= deadlineMs) {
      logger.log('system', `target duration reached (${targetHours}h); wrapping up night shift`);
      break;
    }

    const scenario = state.scenarios[state.currentIndex];
    if (scenario.status === 'done') {
      state.currentIndex += 1;
      continue;
    }

    scenario.status = 'in_progress';
    scenario.attempts += 1;
    state.currentStep = 'chaos_inject';
    store.save(state);

    const engineMode = flags.engine === 'atomic' ? 'atomic' : 'stepwise';
    const chaosResult = await runChaosScenario({
      rootDir: ROOT_DIR,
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

    if (!chaosResult.audit.consistent) {
      state.totals.inconsistenciesFound += 1;
      logger.log(
        'chaos',
        `${scenario.id} | SIGKILL after ${scenario.faultPoint} exposed ${chaosResult.audit.violations.map((v) => v.code).join(', ')}`
      );

      if (mode === 'full') {
        state.currentStep = 'omega_analyze';
        store.save(state);
        const omegaTurn = await runOmegaAgentTurn({
          specPath: path.join(ROOT_DIR, 'agents', 'crash-auditor.agent.json'),
          input: `Analyze crash scenario ${scenario.id} with violations: ${JSON.stringify(chaosResult.audit.violations)}`
        });
        logger.log('omega', `${scenario.id} | auditor status=${omegaTurn.status}`);

        state.currentStep = 'tirion_repair';
        state.totals.repairsAttempted += 1;
        store.save(state);

        const repair = await runTirionRepair({
          sandboxDir: chaosResult.sandboxDir,
          scenario,
          violations: chaosResult.audit.violations,
          sonarIssues: sonarStatus.issues
        });
        scenario.repairStatus = repair.status;
        scenario.notes.push(repair.output.slice(0, 240));
        if (repair.status === 'repaired') {
          state.totals.repairsSucceeded += 1;
        }
        logger.log('tirion', `${scenario.id} | repair=${repair.status}`);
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

    if (cycleDelayMs > 0 && state.currentIndex < state.scenarios.length && !shuttingDown) {
      await sleep(cycleDelayMs);
    }
  }

  if (state.currentIndex >= state.scenarios.length || (deadlineMs && Date.now() >= deadlineMs)) {
    state.status = 'completed';
    store.save(state);
  } else {
    state.status = 'paused';
    store.save(state);
  }

  const latestSonar = await fetchSonarStatus();
  const reportMd = buildMorningReportMarkdown({
    runState: state,
    sonarStatus: latestSonar,
    tirionInfo,
    omegaConfig
  });
  const reportPath = writeMorningReport(ROOT_DIR, reportMd);
  logger.log('report', `morning report generated (${path.basename(reportPath)})`);
}

async function generateReportOnly() {
  const store = new CheckpointStore(ROOT_DIR);
  if (!store.exists()) {
    console.error('No checkpoint found at state/checkpoint.json. Run a shift first.');
    process.exitCode = 1;
    return;
  }
  const [sonarStatus, tirionInfo, omegaConfig] = await Promise.all([
    fetchSonarStatus(),
    detectTirion(),
    getOmegaModelConfig()
  ]);
  const runState = store.load();
  const markdown = buildMorningReportMarkdown({
    runState,
    sonarStatus,
    tirionInfo,
    omegaConfig
  });
  const reportPath = writeMorningReport(ROOT_DIR, markdown);
  console.log(`Updated report: ${reportPath}`);
}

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
