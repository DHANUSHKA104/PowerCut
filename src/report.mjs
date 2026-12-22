import fs from 'node:fs';
import path from 'node:path';
import { redactSensitive, resolveWithinWorkspace } from './safety.mjs';

/**
 * Builds the Morning Report Markdown directly from real run state,
 * actual SonarQube status, and real log metrics. Never fabricates figures.
 * @param {object} options
 * @returns {string}
 */
export function buildMorningReportMarkdown({
  runState,
  sonarStatus,
  tirionInfo,
  omegaConfig
}) {
  const scenarios = runState.scenarios ?? [];
  const executed = scenarios.filter((s) => s.status !== 'pending');
  const failedScenarios = scenarios.filter((s) => s.crashDetected && s.invariantsBroken.length > 0);
  const repairedScenarios = scenarios.filter((s) => s.repairStatus === 'repaired');
  const unfixedOrBlocked = scenarios.filter(
    (s) => s.invariantsBroken.length > 0 && s.repairStatus !== 'repaired'
  );

  const durationMs =
    new Date(runState.lastUpdatedAt || Date.now()).getTime() -
    new Date(runState.startedAt || Date.now()).getTime();
  const durationHours = (Math.max(0, durationMs) / 3600000).toFixed(2);

  const lines = [
    '# PowerCut Morning Report',
    '',
    `> **Run ID:** \`${runState.runId}\`  `,
    `> **Mode:** \`${runState.mode}\` | **Status:** \`${runState.status}\` | **Elapsed:** \`${durationHours}h\` | **Crash Recoveries (Pull-the-Plug Resumes):** \`${runState.resumptions ?? 0}\``,
    '',
    '## Executive Summary',
    '',
    `- **Scenarios executed:** ${executed.length} / ${scenarios.length}`,
    `- **Mid-transaction crashes injected (tracked child SIGKILL):** ${runState.totals?.crashesInjected ?? 0}`,
    `- **Real state-corruption incidents detected:** ${failedScenarios.length}`,
    `- **Autonomous Tirion repairs completed:** ${repairedScenarios.length}`,
    `- **Open / unverified issues needing attention:** ${unfixedOrBlocked.length}`,
    '',
    '## Tooling & Gate Verification (Real Status)',
    '',
    '| Component | Status | Detail |',
    '| :--- | :--- | :--- |',
    `| **Omega Framework** | ${omegaConfig.connected ? 'CONNECTED' : 'ECHO / LOCAL'} | Vendor: \`${omegaConfig.vendor}\`, Model: \`${omegaConfig.model}\` |`,
    `| **Tirion Coding Agent** | ${tirionInfo.installed ? 'INSTALLED' : 'NOT INSTALLED'} | ${tirionInfo.installed ? 'Ready via Omega subagent' : 'Install Tirion to run code repairs'} |`,
    `| **SonarQube Quality Gate** | ${sonarStatus.qualityGate} | ${redactSensitive(sonarStatus.detail)} |`,
    '',
    '## Scenario Breakdown',
    '',
    '| Scenario | Fault Boundary | Invariants Broken | Repair Status |',
    '| :--- | :--- | :--- | :--- |'
  ];

  for (const s of executed.slice(0, 40)) {
    const broken =
      s.invariantsBroken.length > 0
        ? s.invariantsBroken.map((v) => `\`${v.code}\``).join(', ')
        : 'None (Atomic)';
    lines.push(`| \`${s.id}\` | \`${s.faultPoint}\` | ${broken} | \`${s.repairStatus}\` |`);
  }

  if (executed.length > 40) {
    lines.push(`| ... | ... | *(${executed.length - 40} additional executed scenarios omitted for brevity; see \`state/checkpoint.json\`)* | ... |`);
  }

  lines.push('', '## Honest Errors & Action Items', '');

  if (unfixedOrBlocked.length === 0 && sonarStatus.qualityGate === 'OK') {
    lines.push('- All detected crash-consistency flaws were repaired and SonarQube Quality Gate passed.');
  } else {
    if (!tirionInfo.installed) {
      lines.push('- **Tirion not installed yet:** Faults were caught with real SQLite evidence, but autonomous code repair requires Tirion to be installed and connected.');
    }
    if (!sonarStatus.configured) {
      lines.push('- **SonarQube not configured yet:** Set `SONAR_PROJECT_KEY` and `SONAR_TOKEN` in `.env` for live Quality Gate verification.');
    }
    for (const s of unfixedOrBlocked.slice(0, 10)) {
      const codes = s.invariantsBroken.map((v) => v.code).join(', ');
      const lastNote = s.notes?.at(-1) ?? 'Pending repair';
      lines.push(`- \`${s.id}\`: detected [${codes}] — status \`${s.repairStatus}\` (${redactSensitive(lastNote)})`);
    }
  }

  lines.push('', `_Generated at ${new Date().toISOString()} from real PowerCut checkpoint data._`, '');
  return redactSensitive(lines.join('\n'));
}

/**
 * Writes the Morning Report markdown file inside reports/morning-report.md.
 * @param {string} rootDir
 * @param {string} markdown
 * @returns {string}
 */
export function writeMorningReport(rootDir, markdown) {
  const reportPath = resolveWithinWorkspace(rootDir, 'reports/morning-report.md');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, markdown, 'utf8');
  return reportPath;
}
