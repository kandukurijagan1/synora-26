# SYNORA-26 — Rollback Guide

**Date:** 2027-01-02  
**Golden Rule:** Rollbacks must preserve all participant registrations, payments, attendance, judge scores, and immutable audit logs. Never run `DROP TABLE` on `public.teams`, `audit_logs`, `security_alerts`, or `email_dispatch_log`.

---

## 1. Database Migration Rollbacks
| Migration | Rollback File | Data Impact | Notes |
|---|---|---|---|
| `049_signed_qr_and_atomic_attendance.sql` | [`supabase/rollbacks/049_rollback.sql`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/rollbacks/049_rollback.sql) | Non-destructive | Drops new v3 QR & atomic attendance RPCs + `trg_protect_qr_revoked_at`. Retains `qr_signing_keys` & `teams.qr_revoked_at` by default (commented drops optional). Pre-049 client fallback resumes cleanly. |
| `048_certificate_security_and_external_rule.sql` | Revert function/trigger SQL manually only if broken | Non-destructive | Keep `email_dispatch_log` immutability trigger whenever possible. |
| `047_organizer_intrusion_tracking_and_email_blocks.sql` | `supabase/rollbacks/047_rollback.sql` (if present) / disable block UI | Preserves block logs | Only unblock individual emails via `admin_unblock_email()` rather than dropping table. |
| `044` / `045` | `supabase/rollbacks/044_rollback.sql`, `045_rollback.sql` | Non-destructive | Use ONLY for emergency outage — temporarily loosens column RBAC; re-apply promptly. |

## 2. Frontend / Netlify Rollback
1. Open Netlify Dashboard -> **Deploys** -> select the previous green production deploy (`26b1f13` or `53fe23c` baseline) -> **Publish deploy** (takes <10s, zero rebuild).
2. Or revert commit locally (`git revert <sha>` — never force-push `main`) after owner approval.
3. Because `sw.js` and `index.html` use `Cache-Control: no-cache, no-store, must-revalidate`, clients pick up the rolled-back bundle on next reload.

## 3. Edge Function Rollback
- In Supabase Dashboard -> **Edge Functions** -> select affected function (`send-certificate-email`, `firebase-claim-role`, `organizer-otp-exchange`, `telegram-security-guard`, etc.) -> redeploy previous clean version from git commit (`git show <prev-sha>:supabase/functions/<name>/index.ts`).
- Keep `Verify JWT = OFF` on `telegram-security-guard` (it authenticates strictly via `x-synora-webhook-secret`!).

## 4. Google Apps Script Rollback
1. Open Apps Script Editor -> **Deploy -> Manage deployments** -> edit active Web App deployment -> select previous version **`Version 10`** -> **Deploy**.
2. Same deployment URL stays active; no website/APK rebuild required.
3. *Emergency note:* Rolling back to Version `10` re-exposes legacy `doGet` actions until Version `11` is re-fixed and redeployed, so set `REGISTRATIONS_FORCE_CLOSED = true` if rolling back during an active incident.

## 5. Android APK Rollback
- Do **not** decrement `versionCode` (Android blocks downgrades). Instead, rebuild the last known-good commit with an incremented `versionCode` and publish updated `version.json` + SHA-256.

## 6. Emergency Freeze (Fastest Safe Stop)
If anything behaves unexpectedly during the event:
- Toggle **Emergency Lockdown ON** in Organizer Desk (`set_security_lockdown(true, '<reason>')`) — freezes non-admin mutations while preserving read access & data.
- Set Apps Script Property `REGISTRATIONS_FORCE_CLOSED = true` to freeze Sheets registrations instantly (`0ms`).
