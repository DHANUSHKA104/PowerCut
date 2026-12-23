# PowerCut — Six-Hour Night Shift Evidence Summary

- **Public Repository:** https://github.com/DHANUSHKA104/PowerCut (`main` branch, MIT License)
- **Agents & Analysis Stack:** Omega (`google` / `gemini-3.5-flash-lite`), Tirion CLI (sandboxed repair subagent), SonarQube Cloud (`DHANUSHKA104_PowerCut`)

---

## 1. Completed Six-Hour Unattended Run (`pc-2026-12-23T08-05-04-957Z`)

- **Command:** `npm run night-shift:full -- --hours 6`
- **Pacing & Cooldown Configuration:** `POWERCUT_CYCLE_DELAY_MS=1350000` (22.5 min per scenario), `POWERCUT_QUOTA_COOLDOWN_MS` fallback `900000` ms default
- **Start Timestamp:** `2026-12-23 13:35:04` (local)
- **End Timestamp:** `2026-12-23 19:35:05` (local) (`target duration reached (6h); wrapping up night shift`)
- **Status / Duration:** `completed` | **Elapsed:** `6.00h` | **Pull-the-Plug Resumes:** `0`

### Scenario Outcome Totals (`15 / 60` Executed)
- **Mid-transaction crashes injected (tracked child `SIGKILL`):** `15`
- **Real state-corruption incidents detected:** `13`
- **Repairs verified (`repaired_verified` — post-repair `SIGKILL` + regression tests passed):** `12`
- **Already atomic (`not_needed_atomic` — zero invariant violations):** `2`
- **Open / unverified (`repair_unverified`):** `1` (`c1-acquire_lock-crash-only` — `STALE_LOCK_LEFT` cleared after patch, `testsPassed=false`)

### Executed Scenarios Breakdown

| # | Scenario | Fault Boundary | Invariants Broken | Final Outcome |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `c1-acquire_lock-crash-only` | `acquire_lock` | `STALE_LOCK_LEFT` | `repair_unverified` |
| 2 | `c1-acquire_lock-crash-and-retry` | `acquire_lock` | None (Atomic) | `not_needed_atomic` |
| 3 | `c1-reserve_inventory-crash-only` | `reserve_inventory` | `INVENTORY_ORPHAN_RESERVE`, `STALE_LOCK_LEFT` | `repaired_verified` |
| 4 | `c1-reserve_inventory-crash-and-retry` | `reserve_inventory` | `INVENTORY_ORPHAN_RESERVE` | `repaired_verified` |
| 5 | `c1-debit_wallet-crash-only` | `debit_wallet` | `WALLET_ORDER_MISMATCH`, `INVENTORY_ORPHAN_RESERVE`, `STALE_LOCK_LEFT` | `repaired_verified` |
| 6 | `c1-debit_wallet-crash-and-retry` | `debit_wallet` | `WALLET_ORDER_MISMATCH`, `INVENTORY_ORPHAN_RESERVE` | `repaired_verified` |
| 7 | `c1-create_order-crash-only` | `create_order` | `STALE_LOCK_LEFT`, `MISSING_RECEIPT` | `repaired_verified` |
| 8 | `c1-create_order-crash-and-retry` | `create_order` | `MISSING_RECEIPT`, `DUPLICATE_IDEMPOTENT_ORDER` | `repaired_verified` |
| 9 | `c1-emit_receipt-crash-only` | `emit_receipt` | `STALE_LOCK_LEFT` | `repaired_verified` |
| 10 | `c1-emit_receipt-crash-and-retry` | `emit_receipt` | `DUPLICATE_IDEMPOTENT_ORDER` | `repaired_verified` |
| 11 | `c2-acquire_lock-crash-only` | `acquire_lock` | `STALE_LOCK_LEFT` | `repaired_verified` |
| 12 | `c2-acquire_lock-crash-and-retry` | `acquire_lock` | None (Atomic) | `not_needed_atomic` |
| 13 | `c2-reserve_inventory-crash-only` | `reserve_inventory` | `INVENTORY_ORPHAN_RESERVE`, `STALE_LOCK_LEFT` | `repaired_verified` |
| 14 | `c2-reserve_inventory-crash-and-retry` | `reserve_inventory` | `INVENTORY_ORPHAN_RESERVE` | `repaired_verified` |
| 15 | `c2-debit_wallet-crash-only` | `debit_wallet` | `WALLET_ORDER_MISMATCH`, `INVENTORY_ORPHAN_RESERVE`, `STALE_LOCK_LEFT` | `repaired_verified` |

### HTTP `429 RESOURCE_EXHAUSTED` Circuit-Breaker & Retry Evidence
During scenario #7 (`c1-create_order-crash-only`), upstream API rate limiting tripped the circuit breaker and recovered automatically:

```text
2026-12-23 16:00:02 chaos | c1-create_order-crash-only | SIGKILL after create_order exposed STALE_LOCK_LEFT, MISSING_RECEIPT
2026-12-23 16:00:07 omega-auditor | c1-create_order-crash-only | status=ok model=gemini-3.5-flash-lite
2026-12-23 16:03:03 tirion | c1-create_order-crash-only | status=repair_failed
2026-12-23 16:03:03 system | 429 RESOURCE_EXHAUSTED from tirion; circuit breaker pausing 65s (hit #1)
2026-12-23 16:04:08 chaos | c1-create_order-crash-only | SIGKILL after create_order exposed STALE_LOCK_LEFT, MISSING_RECEIPT
2026-12-23 16:04:12 omega-auditor | c1-create_order-crash-only | status=ok model=gemini-3.5-flash-lite
2026-12-23 16:06:18 verifier | c1-create_order-crash-only | post-repair SIGKILL + tests verified (processor.mjs, repair.test.mjs)
2026-12-23 16:06:18 tirion | c1-create_order-crash-only | status=repaired_verified
2026-12-23 16:06:21 sonar-verifier | c1-create_order-crash-only | gate=OK omega=ok
```

---

## 2. Earlier Pull-the-Plug (`SIGINT`) & Checkpoint Resume Verification (`pc-2026-12-23T06-30-40-034Z`)

*(Separate earlier verification run, distinct from the uninterrupted 6-hour run above which completed with `Pull-the-Plug Resumes: 0`.)*

- **Run ID:** `pc-2026-12-23T06-30-40-034Z` (`mode=full`, `status=paused`, `elapsed=0.13h`, `Pull-the-Plug Resumes: 1`)
- **Progress Recorded:** `32 / 60` scenarios executed (`11` `repaired_verified`)
- **Sanitized Interrupt & Resume Log Excerpt:**

```text
2026-12-23 12:08:16 system | process interrupted (SIGINT); saving exact state and cleaning tracked workers
2026-12-23 12:08:40 report | morning report generated (morning-report.md)
2026-12-23 12:18:27 system | resumed from checkpoint at scenario 6 of 60 (step=scenario_complete)
```

---

## 3. SonarQube Cloud Quality Gate & Metrics (`main`)

- **Quality Gate:** `OK`
- **Bugs:** `0`
- **Vulnerabilities:** `0`
- **Security Hotspots:** `0`
- **Code Smells:** `3` (`javascript:S8786` in `src/cli.mjs`)
- **Coverage:** `84.5%`
- **Sanitization Note:** This summary omits `.env` secrets, API tokens, email addresses, raw checkpoint state, and local user paths.
