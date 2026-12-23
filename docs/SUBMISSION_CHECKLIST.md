# PowerCut Final Submission & 6-Hour Evidence Checklist

## 1. Six-Hour Unattended Run Evidence Checklist
- [x] **Command used:** `npm run night-shift:full -- --hours 6` with `POWERCUT_CYCLE_DELAY_MS=1350000` (22.5 min per scenario for Gemini free-tier budget; `.env.example` baseline is `180000`, overrideable via `--delay-ms`), `POWERCUT_QUOTA_COOLDOWN_MS` circuit breaker (`900000`ms default / explicit upstream `retryDelay` honoring), and `npm run report` for report regeneration (`npm run night-shift:audit` also available for audit-only mode).
- [x] **Wall-clock span >= 6 hours:** Completed run `pc-2026-12-23T08-05-04-957Z` ran from `2026-12-23 13:35:04` to `2026-12-23 19:35:05` (`Elapsed: 6.00h`, `Status: completed`).
- [x] **Genuine multi-agent activity:** Verified across all 5 SQLite invariants (`WALLET_ORDER_MISMATCH`, `INVENTORY_ORPHAN_RESERVE`, `STALE_LOCK_LEFT`, `MISSING_RECEIPT`, `DUPLICATE_IDEMPOTENT_ORDER`) with real `sonarqube`, `omega-mapper`, `chaos`, `omega-auditor`, `tirion`, `verifier`, `sonar-verifier`, `429` circuit-breaker recovery, and `report` entries (`15 / 60` scenarios: `12` `repaired_verified`, `2` `not_needed_atomic`, `1` `repair_unverified`).
- [x] **Checkpoint durability & Pull-the-Plug proof:** Completed 6-hour run finished with `Pull-the-Plug Resumes: 0`; separate earlier test run (`pc-2026-12-23T06-30-40-034Z`, archived locally) proved `SIGINT` interruption (`12:08:16`) -> checkpoint save -> `--resume` from scenario `6` of `60` (`12:18:27`, `Pull-the-Plug Resumes: 1`).
- [x] **Morning Report:** Regenerated via `npm run report`; `reports/morning-report.md` matches `state/checkpoint.json` (`Elapsed: 6.00h`, `12` verified, `2` atomic, `1` unverified).
- [x] **Sanitized public evidence:** Raw `runs/`, `reports/`, and `state/` stay gitignored locally (and archived in `state/archives/`); sanitized summary published at [docs/evidence/night-shift-6h-summary.md](evidence/night-shift-6h-summary.md).
- [ ] **Security clean:** Re-run `npm test` and `npm run security:check` after documentation updates.

## 2. Final Hackathon Submission Checklist
- [x] Public GitHub repository (`https://github.com/DHANUSHKA104/PowerCut`) with `LICENSE` (MIT), `README.md`, `.env.example`, and zero committed secrets.
- [x] SonarQube Cloud connected to `main` with **Quality Gate = OK** (`Bugs: 0`, `Vulnerabilities: 0`, `Security Hotspots: 0`, `Code Smells: 3`, `Coverage: 84.5%`) and passing GitHub Actions CI.
- [x] Sanitized 6-hour run + Pull-the-Plug evidence summary ready in [docs/evidence/night-shift-6h-summary.md](evidence/night-shift-6h-summary.md) (local archives intact under `state/archives/`).
- [ ] Demo video recorded and uploaded (**3:00 maximum**) following [docs/DEMO_SCRIPT.md](DEMO_SCRIPT.md).
- [ ] Star `future-agi/omega` on GitHub + complete submission and WeMakeDevs feedback forms before **Dec 23, 2026, 11:59 PM IST**.
