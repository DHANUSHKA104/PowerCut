# PowerCut 3-Minute Demo Script & Exact Commands

Keep total video runtime **under 3:00** (target **2:50**) while covering all required evidence without overwriting local 6-hour artifacts.

> **Important:** Do **not** run `npm run night-shift:full`, `night-shift:audit`, or `night-shift:resume` against the active workspace during recording unless you first back up `state/checkpoint.json`, `runs/night-shift.log`, and `reports/morning-report.md`. Using read commands and `npm run doctor` / `npm test` / `npm run security:check` keeps your 6-hour evidence untouched.

---

## 0:00 – 0:30 | Problem, Architecture & Health Check
- **Show:** `README.md` + `target-app/invariants.mjs` (`WALLET_ORDER_MISMATCH`, `INVENTORY_ORPHAN_RESERVE`, `STALE_LOCK_LEFT`, `MISSING_RECEIPT`, `DUPLICATE_IDEMPOTENT_ORDER`).
- **Run in PowerShell:**
  ```powershell
  npm run doctor
  ```
- **Narration:** *"Multi-step checkouts pass normal tests but corrupt wallets, inventory, and locks if killed mid-transaction. PowerCut combines Omega fault-mapping and crash auditing, Tirion sandboxed repairs, and SonarQube Cloud verification inside strict workspace and tracked-PID boundaries."*

## 0:30 – 1:35 | Beat 1: Completed 6-Hour Run & 429 Circuit-Breaker Recovery
- **Show:** `runs/night-shift.log` (`pc-2026-12-23T08-05-04-957Z`) and `docs/evidence/night-shift-6h-summary.md`.
- **Run in PowerShell:**
  ```powershell
  Get-Content runs\night-shift.log | Select-String "pc-2026-12-23T08-05-04-957Z|16:03:03|16:06:18|19:35:0"
  ```
- **Narration:** *"Our unattended 6-hour run executed from 13:35:04 to 19:35:05, completing 15 chaos scenarios paced inside free-tier limits. At 16:03:03, Tirion hit a Gemini `429 RESOURCE_EXHAUSTED` quota limit—PowerCut's circuit breaker paused 65 seconds, rolled back the attempt, retried `c1-create_order-crash-only`, and verified the patch with post-repair `SIGKILL` plus tests at 16:06:18."*

## 1:35 – 2:15 | Beat 2: Honest Morning Report & Pull-the-Plug Checkpoint Proof
- **Show:** `reports/morning-report.md` and the archived earlier Pull-the-Plug test (`state/archives/pc-2026-12-23T06-30-40-034Z`).
- **Run in PowerShell:**
  ```powershell
  Get-Content reports\morning-report.md -TotalCount 25
  Get-Content state\archives\pc-2026-12-23T06-30-40-034Z\night-shift.log | Select-String "SIGINT|resumed from checkpoint"
  ```
- **Narration:** *"The 6-hour Morning Report logs 12 `repaired_verified`, 2 `not_needed_atomic`, and 1 honest `repair_unverified` failure where regression tests failed. Separately, in our earlier Pull-the-Plug verification run (`pc-2026-12-23T06-30-40-034Z`), interrupting via `SIGINT` persisted exact checkpoint state and `npm run night-shift:resume` resumed cleanly from scenario 6 of 60."*

## 2:15 – 2:50 | Beat 3: SonarQube Quality Gate, Tests & Security Verification
- **Show:** SonarQube Cloud dashboard for `DHANUSHKA104/PowerCut` (`Quality Gate: OK`, `0` Bugs, `0` Vulnerabilities, `0` Security Hotspots, `3` Code Smells, `84.5%` Coverage) + GitHub repository (`https://github.com/DHANUSHKA104/PowerCut`, MIT License).
- **Run in PowerShell:**
  ```powershell
  npm test
  npm run security:check
  ```
- **Narration:** *"PowerCut passes its unit and crash-consistency suite, blocks committed secrets or local paths via `npm run security:check`, and holds a passing SonarQube Cloud Quality Gate on `main` at 84.5% coverage."*
