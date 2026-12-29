# UNAUTHORIZED_DATABASE_ACCESS_REPORT — SYNORA-26 / CRISPR '26

**Audit Date:** 2026-12-29  
**Production DB (`kkxhnsqtigeqgcbljniu`):** Read-only inspection only (`18 MB / 500 MB`, `24` teams, `0` active PS slots, `21` `public` tables — **all 21 have `rowsecurity = true`**).  
**Staging DB (`kiossshtvsrdmlbtqtez`):** `17` `public` tables — **all 17 have `rowsecurity = true`**.

---

## 1. Zero-Policy Lockout Tables (Deny-All to Clients)

Tables intentionally configured with RLS enabled and **0 client policies** (`service_role` / `SECURITY DEFINER` RPCs only — confirmed `403` in live staging tests):
- Production: `active_sessions`, `background_jobs`, `external_auth_identities`, `registration_counters`, `registration_sync_queue`, `security_rate_limits`, `user_ping_dismissals`, `user_pings`.
- Staging: `auth_onboarding_status` (from Migration `041`), `background_jobs`, `external_auth_identities`, `registration_counters`, `registration_sync_queue`.

---

## 2. `SECURITY DEFINER` RPC Surface Audit (Production `kkxhnsqtigeqgcbljniu`)

- **Mutating RPCs:** `anon_exec = false`, `pub_exec = false` on **every** mutating function.
- **Intentionally Public (`anon_exec = true`) Read-Only RPCs (5):**
  1. `get_problem_statement_usage()` — non-PII slot counts.
  2. `get_public_leaderboard()` — public rankings (respects `leaderboard_frozen`).
  3. `get_public_pass(p_query text)` — masked public pass lookup.
  4. `get_registration_gate_status()` — open/closed status.
  5. `is_registration_currently_open()` — boolean gate.
- **Pure SQL Helpers (`pub_exec = true`, `SECURITY INVOKER`):** `extract_lower_emails(jsonb)`, `normalize_utr(text)`.
- **Privileged Admin RPCs:** `delete_team_registration`, `get_active_sessions`, `get_system_health_snapshot`, `get_system_usage_stats`, `list_event_feedback_analytics`, `list_support_tickets`, `requeue_failed_background_jobs`, `requeue_failed_sync_jobs`, `send_user_ping`, `set_registration_edit_access`, `set_team_payment_status`, and (staging/041) `get_auth_onboarding_readiness` — **all** call `public.auth_has_role(...)` internally.
- **`search_path` Hardening (Migration `043`):** Pins `SET search_path = pg_catalog, public, pg_temp` on the 5 RPCs that previously used `'public'`:
  - `delete_team_registration(text)`
  - `get_active_sessions(integer)`
  - `send_user_ping(text, text, text, text, integer, text)`
  - `set_registration_edit_access(text, boolean)`
  - `set_team_payment_status(text, text, text)`
  *(Note: `clear_my_active_session` and `dismiss_user_ping` also use `search_path=public` on prod; low risk and can be added in a later maintenance migration.)*

---

## 3. Email Verification Enforcement in RLS & Storage (Migration `043`)

Before Migration `043`, **6 non-staff ownership policies** and **2 `storage.objects` policies** matched `auth.jwt() ->> 'email'` without calling `(select public.auth_email_is_verified())`:
1. `public.organizer_access` — `"Users read own access row"`
2. `public.event_feedback` — `"Leader reads own or staff reads all feedback"`
3. `public.multi_judge_scores` — `"Judge reads own or staff reads all scores"`
4. `public.multi_judge_scores` — `"Admin or unlocked owner updates score"`
5. `public.support_tickets` — `"Users read own support tickets"`
6. `public.teams` — `"Authorized staff or verified leader insert team"`
7. `storage.objects` — `"Authenticated upload submissions"` (`submissions` private bucket)
8. `storage.objects` — `"Leader read own submissions"` (`submissions` private bucket)

Migration `043` (`supabase/migrations/043_security_hardening_email_verified.sql`, with full rollback `supabase/rollbacks/043_rollback.sql`) adds `(select public.auth_email_is_verified())` to all 8 policies using InitPlan scalar subselects so there is **zero** regression on 500-team query latency.

---

## 4. Storage Bucket Controls

| Bucket | Visibility | Max Size | Access Rule |
|---|---|---|---|
| `event-media` | Public | 5 MB | Public static event banners/assets |
| `receipts` | Private | 5 MB | Upload via `upload-registration-doc` (`upsert: false`, magic-byte check, DB rate limit); staff read |
| `submissions` | Private | 10 MB | Leader upload/read scoped to `t.team_id || '/%'` + **verified email (043)** + `checked_in = true` + `project_submission_enabled = true`; staff override limited to `admin`/`coordinator` |

---

## 5. Open Hardening Advisory (`Staff update teams` — SEC-F4)

Production & staging policy `"Staff update teams"` grants `UPDATE` on `public.teams` to `ARRAY['admin', 'coordinator', 'reception', 'verifier']` without column-level restriction via PostgREST. A compromised `reception` or `verifier` account cannot touch `organizer_access`, `event_config`, `problem_statements`, `audit_logs`, or delete teams, but could theoretically modify columns such as `leader_email` or `payment_status` directly via PostgREST (bypassing `set_team_payment_status`).  
**Audited direct client write sites:** `src/services/supabaseApi.ts:1519` (`setTeamCheckinPartialInSupabase`), `1539` (`bulkSetTeamCheckinInSupabase`), `1553`/`1563` (`upsertTeamToSupabase` / bulk upsert), and `src/services/platformService.ts:1292` (`certificate_emailed_at`).  
**Recommendation (stage & verify before prod):** add a `BEFORE UPDATE` trigger restricting non-`admin` updates to operational columns (`checked_in`, `checkin_time`, `verified_by`, `certificate_status`, `certificate_emailed_at`) after refactoring `upsertTeamToSupabase` callers so `coordinator`/`reception` workflows stay unbroken. (Not drafted blind without live staging SQL access in this session.)
