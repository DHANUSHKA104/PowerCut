# PowerCut — Autonomous Mid-Transaction Crash-Consistency Crew

**PowerCut** is an autonomous overnight engineering crew built for the **WeMakeDevs Night Shift Hackathon** using **Omega** (Future AGI), **Tirion** (Sonar), and **SonarQube Cloud**.

Instead of only waiting for daytime crashes, PowerCut spends the night **pulling the plug on multi-step application workflows right between database and wallet operations**, detecting real state corruption (debited wallets with missing orders, stale locks, duplicate charges on retry), invoking **Tirion** via **Omega** to harden the code into atomic idempotent transactions, verifying against **SonarQube**, and delivering an honest **Morning Report**.

---

## Architecture

```text
  [PowerCut Orchestrator (Omega Durable Crew)]
         │
         ├─► 1. Fault Mapper (agents/fault-mapper.agent.json)
         │      Maps multi-step boundaries in target-app/processor.mjs
         │
         ├─► 2. Sandboxed Chaos Injector (src/chaos-runner.mjs)
         │      Spawns child worker -> sends SIGKILL at exact step boundary
         │      -> runs retry -> audits SQLite invariants (target-app/invariants.mjs)
         │
         ├─► 3. Crash Auditor + Tirion Subagent (src/tirion-adapter.mjs)
         │      `omega subagent run --command tirion` repairs sandboxed module
         │      and generates crash-consistency regression tests
         │
         ├─► 4. SonarQube Verifier (src/sonar-adapter.mjs)
         │      Queries live SonarQube Quality Gate & unresolved issues
         │      and feeds findings back into Tirion repairs
         │
         └─► 5. Durable Checkpointer & Morning Report (src/checkpoint.mjs, src/report.mjs)
                Persists state/checkpoint.json atomically -> survives Pull-the-Plug
                Logs sanitized events to runs/night-shift.log
                Generates reports/morning-report.md
```

---

## Security & PC Protection Guardrails
- **Workspace Boundary Lock (`src/safety.mjs`):** All file reads/writes are canonicalized and confined strictly inside the repository root.
- **Tracked Child-PID Termination Only:** `TrackedProcessRegistry` refuses to terminate any PID that PowerCut did not spawn itself.
- **Zero Committed Secrets & Log Redaction:** `.env` is ignored; `redactSensitive()` strips API keys, tokens, emails, and user home paths from `runs/night-shift.log` and `reports/morning-report.md`.
- **Pre-Push Secret Check:** Run `npm run security:check` before committing or pushing.

---

## Quickstart

### 1. Prerequisites
- **Node.js** `>= 22.18.0` (uses built-in `node:sqlite` and `node:test`)
- **Omega CLI** (`@future-agi/omega`)
- **Tirion CLI** (Sonar coding agent)
- **SonarQube Cloud** project connected to this repository

### 2. Configure Environment
```bash
cp .env.example .env
# Fill in OMEGA_MODEL_API_KEY, SONAR_PROJECT_KEY, and SONAR_TOKEN locally in .env
```

### 3. Verify Environment & Tests
```bash
npm run doctor
npm run omega:validate
npm test
npm run security:check
```

### 4. Run Night Shift & Pull-the-Plug Recovery
```bash
# Audit-only local crash-consistency check (no AI key needed):
npm run night-shift:audit

# Full 6-hour autonomous night shift (Omega + Tirion + SonarQube):
node src/cli.mjs run --mode full --hours 6 --delay-ms 15000

# Resume cleanly after interrupting / pulling the plug mid-run:
npm run night-shift:resume
```

---

## Artifacts Generated
- `runs/night-shift.log` — Sanitized, timestamped overnight execution log.
- `state/checkpoint.json` — Atomic step-level progress store for Pull-the-Plug recovery.
- `reports/morning-report.md` — Morning handover summary with real counts, repairs, errors, and SonarQube gate status.

---

## License
Released under the [MIT License](LICENSE).
