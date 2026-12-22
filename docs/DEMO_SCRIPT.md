# PowerCut 3-Minute Demo Script & Exact Commands

Keep total video runtime **3:00 or under** and show all 3 required hackathon beats:

---

## 0:00 – 0:25 | Problem & Architecture
- **Show:** `README.md` + `target-app/processor.mjs` (`executeCheckoutStepwise` vs `executeCheckoutAtomic`).
- **Narration:** "Real production outages happen when a server crashes halfway between debiting a wallet and saving an order. PowerCut is an Omega + Tirion agent crew that spends the night pulling the plug on multi-step workflows, catching SQLite corruption, and shipping SonarQube-verified fixes by morning."

## 0:25 – 1:10 | Beat 1: Tirion Coding & Verifying Fixes
- **Run live or show recorded clip:**
  ```powershell
  npm run doctor
  node src/cli.mjs run --mode full --limit 1
  ```
- **Show:** Terminal output of `omega-mapper`, `chaos` (`SIGKILL after debit_wallet`), `omega-auditor`, `tirion` modifying `target-app/processor.mjs` inside `.powercut-sandbox/`, and `verifier` confirming post-repair `SIGKILL` + `node --test` pass (`repaired_verified`).

## 1:10 – 1:50 | Beat 2: SonarQube Cloud Quality Gate on `main`
- **Show:** SonarQube Cloud dashboard for `DHANUSHKA104/PowerCut` (`main` branch Quality Gate **PASSED**, LCOV test coverage, 0 open blockers) + `npm run test:coverage` + `npm run security:check`.

## 1:50 – 2:30 | Beat 3: Live "Pull-the-Plug" Test
- **Run live:**
  ```powershell
  node src/cli.mjs run --mode audit --delay-ms 3000
  ```
- Press `Ctrl+C` after 2 scenarios complete, show `state/checkpoint.json` and `runs/night-shift.log`, then run:
  ```powershell
  npm run night-shift:resume
  ```
- **Point out:** `resumed from checkpoint at scenario 3 of 10` — zero completed scenarios repeated.

## 2:30 – 3:00 | Six-Hour Run Log & Morning Report
- **Show:** Tail of the real 6-hour `runs/night-shift.log` + `reports/morning-report.md` summarizing real crashes caught, repairs verified, honest errors/skips, and SonarQube gate status.
