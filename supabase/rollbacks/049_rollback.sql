-- Rollback for Migration 049: Server-Signed QR Passes & Atomic Attendance RPCs
-- Non-destructive to participant registrations, check-ins, payments, or scores.

drop function if exists public.bulk_set_attendance_atomic(text[], boolean);
drop function if exists public.unmark_attendance_atomic(text);
drop function if exists public.record_attendance_atomic(text, boolean);
drop function if exists public.verify_signed_qr_pass(text);
drop function if exists public.revoke_team_qr_pass(text);
drop function if exists public.issue_signed_qr_pass(text);
drop function if exists public.qr_compute_signature(text, text, bigint);
drop function if exists public.qr_constant_time_eq(text, text);

drop trigger if exists trg_protect_qr_revoked_at on public.teams;
drop function if exists public.protect_qr_revoked_at();

-- Keep qr_signing_keys & teams.qr_revoked_at only if retaining history; uncomment to drop:
-- drop table if exists public.qr_signing_keys;
-- alter table public.teams drop column if exists qr_revoked_at;

notify pgrst, 'reload schema';
