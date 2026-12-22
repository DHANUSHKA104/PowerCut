# PowerCut Final Submission & 6-Hour Evidence Checklist

## 1. Six-Hour Unattended Run Evidence Checklist
- [ ] **Command used:** `node src/cli.mjs run --mode full --hours 6 --delay-ms 180000`
- [ ] **Wall-clock span >= 6 hours:** First and final timestamps in `runs/night-shift.log` span at least 6 hours.
- [ ] **Genuine multi-agent activity:** Log shows real `sonarqube`, `omega-mapper`, `chaos`, `omega-auditor`, `tirion`, `verifier`, `sonar-verifier`, and `report` entries.
- [ ] **Checkpoint durability:** `state/checkpoint.json` shows `status: "completed"`, `resumptions >= 1` (if Pull-the-Plug tested during run), and zero duplicate scenario executions.
- [ ] **Morning Report:** `reports/morning-report.md` matches actual counts in `state/checkpoint.json`.
- [ ] **Security clean:** `npm run security:check` passes on `runs/night-shift.log`, `reports/morning-report.md`, and all tracked files.

## 2. Final Hackathon Submission Checklist
- [ ] Public GitHub repository (`https://github.com/DHANUSHKA104/PowerCut`) with `LICENSE` (MIT), `README.md`, `.env.example`, and zero committed secrets.
- [ ] SonarQube Cloud connected to `main` with **Quality Gate = PASSED** (via `.github/workflows/sonar.yml` or SonarCloud analysis).
- [ ] Real `runs/night-shift.log` (6+ hour unattended run) committed to repo.
- [ ] Real `reports/morning-report.md` committed to repo.
- [ ] Pull-the-Plug recovery demonstrated and documented.
- [ ] Demo video recorded and uploaded (**3:00 maximum**), covering Tirion building/patching, Omega agents + SonarQube, and live Pull-the-Plug resume.
- [ ] Star `future-agi/omega` on GitHub + complete WeMakeDevs feedback form before **Dec 23, 2026, 11:59 PM IST**.
