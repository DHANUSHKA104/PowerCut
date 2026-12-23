# PowerCut — Autonomous Mid-Transaction Crash-Consistency Crew

**PowerCut** is an autonomous overnight engineering crew built for the **WeMakeDevs Night Shift Hackathon** using **Omega** (`1.8.3`, Future AGI), **Tirion** (`0.6.0.998`, Sonar), and **SonarQube Cloud**.

Instead of waiting for production outages caused by mid-transaction crashes, PowerCut spends the night **pulling the plug (`SIGKILL`) on multi-step application workflows right between database and wallet operations**, detecting real SQLite state corruption, diagnosing failures with **Omega** agents, invoking **Tirion** as an Omega subagent to harden the code and generate regression tests, re-attacking the patched code to verify zero corruption, checking **SonarQube Cloud**, and delivering an honest **Morning Report**.

---

## Architecture & Multi-Agent Workflow

```text
  [PowerCut Orchestrator (src/cli.mjs + src/checkpoint.mjs)]
         │
         ├─► 1. Fault Mapper (agents/fault-mapper.agent.json via Omega)
         │      Maps multi-step boundaries in target-app/processor.mjs
         │
         ├─► 2. Sandboxed Chaos Injector (src/chaos-runner.mjs)
         │      Copies target-app/ -> .powercut-sandbox/<scenario>/
         │      Spawns tracked child worker -> SIGKILL at exact step boundary
         │      -> optional retry -> audits SQLite invariants (target-app/invariants.mjs)
         │
         ├─► 3. Crash Auditor (agents/crash-auditor.agent.json via Omega)
         │      Diagnoses all 5 SQLite invariants:
         │      WALLET_ORDER_MISMATCH, INVENTORY_ORPHAN_RESERVE, STALE_LOCK_LEFT,
         │      MISSING_RECEIPT, DUPLICATE_IDEMPOTENT_ORDER
         │
         ├─► 4. Tirion Repair Subagent (src/tirion-adapter.mjs)
         │      `omega subagent run --command tirion.exe` (-C sandboxDir, --access workspace)
         │      Hardens executeCheckoutStepwise + creates target-app/repair.test.mjs
         │      -> Post-repair SIGKILL + test verification (verifySandboxRepair)
         │
         ├─► 5. SonarQube Verifier (src/sonar-adapter.mjs + agents/sonar-verifier.agent.json)
         │      Queries live SonarQube Quality Gate, open issues, and main-branch metrics
         │      Feeds unresolved Sonar findings back into subsequent Tirion prompts
         │
         └─► 6. Durable Checkpointer, Quota Circuit Breaker & Morning Report
                Atomic temp-file-and-rename persistence (`state/checkpoint.json`) -> Pull-the-Plug safe
                HTTP 429 RESOURCE_EXHAUSTED circuit breaker (`POWERCUT_QUOTA_COOLDOWN_MS`)
                Sanitized logs (`runs/night-shift.log`) & report (`npm run report` -> `reports/morning-report.md`)
```

---

## Security & PC Protection Guardrails
- **Workspace Boundary Lock ([safety.mjs](src/safety.mjs)):** Canonical path resolution blocks reads/writes outside the repository root.
- **Tracked Child-PID Termination Only:** `TrackedProcessRegistry` refuses to kill any OS PID that PowerCut did not spawn itself.
- **Zero Committed Secrets & Log Redaction:** `.env` is gitignored; `redactSensitive()` strips API keys, tokens, emails, and local Windows user home paths from logs and reports.
- **Tirion Containment:** Invoked strictly inside `.powercut-sandbox/<scenario>/` with `-C <sandboxDir>` and `--access workspace`.
- **Pre-Push Secret Check:** Run `npm run security:check` before committing or pushing.

---

## Setup & Commands

### 1. Prerequisites
- **Node.js** `>= 22.18.0` (uses built-in `node:sqlite` and `node:test`)
- **Omega CLI** (`@future-agi/omega`) authenticated (`omega login google --api-key`)
- **Tirion CLI** (`tirion auth login --setup`)
- **SonarQube Cloud** project connected to `main` via [sonar-project.properties](sonar-project.properties) and [.github/workflows/sonar.yml](.github/workflows/sonar.yml)

### 2. Local Configuration
```powershell
Copy-Item .env.example .env
# Add SONAR_ORGANIZATION, SONAR_PROJECT_KEY, and SONAR_TOKEN locally in .env (never commit .env).
# Add GitHub repository secret SONAR_TOKEN and variables SONAR_ORGANIZATION / SONAR_PROJECT_KEY for CI.
```

### 3. Verification Commands
```powershell
npm test
npm run test:coverage
npm run omega:validate
npm run security:check
npm run doctor
```

### 4. Night Shift Commands & Pacing (Windows PowerShell)
Ensure your laptop is plugged into AC power with Windows Sleep set to **Never**. Configure pacing in `.env` or via CLI flags:
- `POWERCUT_CYCLE_DELAY_MS` / `--delay-ms`: Per-scenario pacing delay in milliseconds (`.env.example` ships `180000` / 3 min for quick multi-hour baselines; free-tier Gemini daily quota runs use `POWERCUT_CYCLE_DELAY_MS=1350000` / 22.5 min per scenario).
- `POWERCUT_QUOTA_COOLDOWN_MS` / `--quota-cooldown-ms`: Fallback exponential cooldown base when upstream returns HTTP `429 RESOURCE_EXHAUSTED` without an explicit `retryDelay` (defaults to `900000` ms / 15 min, capped at `90` min, and bounded by the run `--hours` deadline). When triggered, PowerCut rolls back the interrupted scenario attempt to `pending`, pauses, and retries automatically.

Available run and report shortcuts:
```powershell
# Six-hour full Night Shift (uses POWERCUT_CYCLE_DELAY_MS and POWERCUT_QUOTA_COOLDOWN_MS from .env)
npm run night-shift:full -- --hours 6

# Override pacing delay explicitly via CLI flag (example: 22.5 minutes = 1350000ms)
node src/cli.mjs run --mode full --hours 6 --delay-ms 1350000

# Audit-only mode (chaos + Omega diagnostics, without Tirion patches)
npm run night-shift:audit

# Regenerate reports/morning-report.md from state/checkpoint.json
npm run report
```

### 5. Pull-the-Plug Recovery Command
If interrupted (`Ctrl+C` or process termination) mid-run, resume from the exact checkpoint without repeating completed scenarios:
```powershell
npm run night-shift:resume
```

---

## Generated Artifacts & Evidence
- `runs/night-shift.log` — Sanitized, timestamped overnight execution log (gitignored local runtime output).
- `state/checkpoint.json` — Atomic step-level progress store for Pull-the-Plug recovery (gitignored local state).
- `reports/morning-report.md` — Morning handover summary with real scenario counts, verified repairs, honest errors, and SonarQube gate status (gitignored local report).
- [docs/evidence/night-shift-6h-summary.md](docs/evidence/night-shift-6h-summary.md) — Sanitized public evidence summary of the completed 6-hour run (`pc-2026-12-23T08-05-04-957Z`) and earlier Pull-the-Plug recovery verification (`pc-2026-12-23T06-30-40-034Z`).

---

## License
Released under the [MIT License](LICENSE).
