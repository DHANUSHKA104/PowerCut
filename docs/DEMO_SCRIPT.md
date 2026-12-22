# PowerCut 3-Minute Demo Video Shot List

Keep total duration **3:00 or under** and cover all 3 mandatory hackathon beats:

## 0:00 – 0:25 | The Hook & Problem
- **Voiceover:** "Real production outages happen when a server crashes halfway between debiting a wallet and saving an order. PowerCut is an autonomous Omega + Tirion crew that spends the night pulling the plug on multi-step workflows, catching SQLite state corruption, and shipping SonarQube-verified fixes by morning."
- **Visual:** Show `README.md` architecture diagram + `target-app/processor.mjs` (`stepwise` vs `atomic`).

## 0:25 – 1:10 | Beat 1: Tirion Building & Patching Code
- **Visual:** Screen clip of **Tirion** working in the PowerCut repo / patching a crash-consistency defect and writing a regression test, followed by `npm test` passing.
- **Voiceover:** "We used Tirion both to build PowerCut and as an Omega subagent worker (`omega subagent run --command tirion`) that turns real crash traces into atomic SQLite transactions."

## 1:10 – 1:55 | Beat 2: Omega Agents + SonarQube in Action
- **Visual:** Terminal running `node src/cli.mjs run --mode full ...`, showing `chaos` injecting `SIGKILL` after `debit_wallet`, catching `WALLET_ORDER_MISMATCH` and `STALE_LOCK_LEFT`, Omega auditing, Tirion repairing, and SonarQube Cloud Quality Gate **PASSED** on `main`.

## 1:55 – 2:35 | Beat 3: Live "Pull-the-Plug" Recovery Test
- **Visual:** Start a run, press `Ctrl+C` (or stop the process) mid-run, show `state/checkpoint.json` + `runs/night-shift.log` logging the interruption, then run `npm run night-shift:resume` and point out it resumes at the exact next scenario without repeating finished work.

## 2:35 – 3:00 | The Morning Report & 6-Hour Proof
- **Visual:** Scroll through the real 6-hour `runs/night-shift.log` and `reports/morning-report.md`, ending on the passing SonarQube Quality Gate badge.
