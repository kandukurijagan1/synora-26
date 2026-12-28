-- ============================================================================
-- Complete Rollback Script for Migration 036
-- Restores `auth.users` FKs (NOT VALID so any external Cognito rows don't fail
-- rollback) and drops `public.auth_email_is_verified()`.
-- Re-apply `035_submit_pk_lookup_and_auth_uid_hardening.sql` and
-- `034_bootstrap_o1_ps_counters_and_slim_payload.sql` immediately before
-- dropping `public.auth_email_is_verified()`.
-- ============================================================================

alter table public.active_sessions
  add constraint active_sessions_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete cascade not valid;

alter table public.user_ping_dismissals
  add constraint user_ping_dismissals_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete cascade not valid;

alter table public.support_tickets
  add constraint support_tickets_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete set null not valid;

alter table public.event_feedback
  add constraint event_feedback_submitted_by_user_id_fkey
  foreign key (submitted_by_user_id) references auth.users(id) on delete set null not valid;

drop function if exists public.auth_email_is_verified();
notify pgrst, 'reload schema';
