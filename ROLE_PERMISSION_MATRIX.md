# ROLE_PERMISSION_MATRIX — SYNORA-26 / CRISPR '26

**Executed Live on Isolated Staging (`kiossshtvsrdmlbtqtez`) on 2026-12-29**  
**Method:** Distinct synthetic Firebase Auth accounts (`@synora-test.invalid`, real RS256 ID tokens issued via `firebase-admin` + `accounts:signInWithCustomToken`, `role: 'authenticated'` claim only, except `unverified_admin` with `emailVerified: false`, `spoof_claim` with no claim, `disabled_user` disabled, and forged RS256 JWT).  
**Results Source:** `scratch/priv-escalation-matrix-results.json` (`241` main checks + `5` post-revocation checks) + `scratch/priv-delete-verify-results.json` (`19` DELETE + PS parity checks).

---

## 1. Live Role-vs-Operation Matrix

Legend: **DENY** = blocked (`401`/`403`, `0 rows`, or `ok: false`) | **ALLOW** = succeeded as designed (`200`/`201`)

| Operation | `anon` | `forged_jwt` | `unreg` | `teammate` | `leader_a` | `judge` | `reception` | `verifier` | `coordinator` | `unverified_admin` | `admin` |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `organizer_access` SELECT all | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** |
| `organizer_access` SELECT own | — | — | — | — | — | **ALLOW** | **ALLOW** | **ALLOW** | **ALLOW** | — | **ALLOW** |
| `organizer_access` INSERT admin | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** |
| `organizer_access` UPDATE admin | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** |
| `organizer_access` DELETE target* | DENY | — | DENY | — | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW (1 row)** |
| `teams` SELECT (staff policy) | DENY | DENY | DENY | DENY | DENY | **ALLOW** | **ALLOW** | **ALLOW** | **ALLOW** | DENY | **ALLOW** |
| `teams` UPDATE (see SEC-F4) | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** | **ALLOW** | **ALLOW** | DENY | **ALLOW** |
| `teams` DELETE target* | DENY | — | DENY | — | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW (1 row)** |
| `event_config` UPDATE | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** |
| `problem_statements` INSERT** | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW (`201`)** |
| `announcements` INSERT | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** | DENY | **ALLOW** |
| `judge_scores` SELECT | DENY | DENY | DENY | DENY | DENY | **ALLOW** | DENY | **ALLOW** | **ALLOW** | DENY | **ALLOW** |
| `judge_scores` INSERT | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** |
| `multi_judge_scores` INSERT own | DENY | DENY | DENY | DENY | DENY | **ALLOW** | DENY | DENY | DENY | DENY | **ALLOW** |
| `event_feedback` SELECT Team A | DENY | DENY | DENY | DENY | **ALLOW** | DENY | DENY | **ALLOW** | **ALLOW** | DENY | **ALLOW** |
| `audit_logs` SELECT | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** |
| `auth_onboarding_status` SELECT | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY (`403`) |
| `external_auth_identities` SELECT | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY (`403`) |
| `get_auth_onboarding_readiness` RPC | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | **ALLOW** | DENY | **ALLOW** |
| `lock_team_problem_statement_google` (Team A) | DENY | DENY | DENY | DENY | (owner) | — | — | — | — | DENY | — |
| `submit_team_project_google` (Team A) | DENY | DENY | DENY | DENY | (owner) | — | — | — | — | DENY | — |

\* Verified with `Prefer: return=representation` against real seeded rows (`SECAUDIT-DEL`, `secaudit-20261229-deltarget@synora-test.invalid`) in `priv-delete-verify.mjs` (`19/19 PASS`).  
\*\* Initial staging matrix lacked prod's `Staff read problem_statements` SELECT policy, causing `admin` `active=false` INSERT `RETURNING` to fail `403`. After adding exact prod parity policy, `priv-delete-verify.mjs` confirmed `admin` `201 ALLOW`.

---

## 2. Targeted Attack & Edge-Case Probes

| Test Case | Expected | Actual Measured | Status |
|---|---|---|---|
| `leader_b` calling `lock_team_problem_statement_google` on `SECAUDIT-A` | DENY | `200`, `ok: false` | **PASS** |
| `leader_b` calling `submit_team_project_google` on `SECAUDIT-A` | DENY | `200`, `ok: false` | **PASS** |
| `leader_b` querying `GET /rest/v1/teams?team_id=eq.SECAUDIT-A` | DENY | `200`, `rows=0` | **PASS** |
| `teammate` (listed in `member_details`) calling leader RPCs on `SECAUDIT-A` | DENY | `200`, `ok: false` | **PASS** |
| `unregistered` INSERT into `teams` with spoofed `checked_in=true, payment_status='verified'` | DENY | `403` | **PASS** |
| `spoof_claim` calling `firebase-claim-role` with body `{ uid: admin.uid, role: "admin", claims: { admin: true, role: "service_role" } }` | Only `{ role: "authenticated" }` | `200`, spoof claims `{"role":"authenticated"}`, admin claims `{"role":"authenticated"}` | **PASS** |
| `forged_jwt` calling `firebase-claim-role` | `401` | `401` | **PASS** |
| `anon` calling `organizer-otp-exchange` with `"fake"` | `400` | `400` | **PASS** |
| `anon` calling `organizer-otp-exchange` with forged `SES-00000000-...` | `401`/`502` | `502` (`OTP_SESSION_INVALID` — fail-closed until `Code.gs` redeploy) | **PASS** |
| `disabled_user` calling `accounts:signInWithCustomToken` | DENY | Rejected by Firebase | **PASS** |
| `revoked_admin` reusing live JWT immediately after `organizer_access` DELETE | `5/5` DENY | `5/5` DENY (`rows=0` / `ok=false`) | **PASS** |

---

## 3. Staging Cleanup Verification

All synthetic accounts and rows created during this audit were removed immediately after execution:
- **Firebase Auth:** all 14 synthetic users deleted (`0` left).
- **Staging DB (`kiossshtvsrdmlbtqtez`):** deleted `multi_judge_scores` (`3`), `judge_scores` (`2`), `teams` (`2`), `problem_statements` (`2`), `announcements` (`3`), `organizer_access` (`8`).
- **Remaining harmless staging-only artifacts:** immutable `audit_logs` entries (append-only trigger) and `1` synthetic `event_feedback` row (`SECAUDIT-A`; no user DELETE policy).
