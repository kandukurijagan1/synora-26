-- ============================================================================
-- Migration 043: Harden Remaining Email-Based RLS Policies & Search Paths
-- ============================================================================
-- Findings addressed by complete privilege-escalation audit (2026-12-29):
--   1. Six non-staff ownership RLS policies matched `auth.jwt() ->> 'email'`
--      without checking `(select public.auth_email_is_verified())`.
--   2. Five privileged SECURITY DEFINER RPCs had `SET search_path = 'public'`
--      instead of `pg_catalog, public, pg_temp`.
--
-- Additive, zero behavioral change for verified Google/Firebase/Supabase users,
-- zero impact on 500-team scalability (uses InitPlan scalar subselect!).
-- Rollback: `supabase/rollbacks/043_rollback.sql`
-- ============================================================================

-- 1. organizer_access: own-row read requires verified email
drop policy if exists "Users read own access row" on public.organizer_access;
create policy "Users read own access row"
on public.organizer_access for select
to authenticated
using (
  (
    (select public.auth_email_is_verified())
    and email = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  )
  or (select public.auth_has_role(array['admin'::text]))
);

-- 2. event_feedback: own-row read requires verified email
drop policy if exists "Leader reads own or staff reads all feedback" on public.event_feedback;
create policy "Leader reads own or staff reads all feedback"
on public.event_feedback for select
to authenticated
using (
  (
    (select public.auth_email_is_verified())
    and pg_catalog.lower(pg_catalog.btrim(submitted_by_email)) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  )
  or (select public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]))
);

-- 3. multi_judge_scores: own-score read/update require verified email
drop policy if exists "Judge reads own or staff reads all scores" on public.multi_judge_scores;
create policy "Judge reads own or staff reads all scores"
on public.multi_judge_scores for select
to authenticated
using (
  (
    (select public.auth_email_is_verified())
    and pg_catalog.lower(pg_catalog.btrim(judge_email)) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  )
  or (select public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]))
);

drop policy if exists "Admin or unlocked owner updates score" on public.multi_judge_scores;
create policy "Admin or unlocked owner updates score"
on public.multi_judge_scores for update
to authenticated
using (
  (select public.auth_has_role(array['admin'::text]))
  or (
    (select public.auth_email_is_verified())
    and pg_catalog.lower(pg_catalog.btrim(judge_email)) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
    and locked = false
  )
)
with check (
  (select public.auth_has_role(array['admin'::text]))
  or (
    (select public.auth_has_role(array['judge'::text]))
    and pg_catalog.lower(pg_catalog.btrim(judge_email)) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  )
);

-- 4. support_tickets: own-ticket read requires verified email
drop policy if exists "Users read own support tickets" on public.support_tickets;
create policy "Users read own support tickets"
on public.support_tickets for select
to authenticated
using (
  (
    (select public.auth_email_is_verified())
    and pg_catalog.lower(pg_catalog.btrim(reporter_email)) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  )
  or (select public.auth_has_role(array['admin'::text, 'coordinator'::text]))
);

-- 5. teams: self-registration insert requires verified email
drop policy if exists "Authorized staff or verified leader insert team" on public.teams;
create policy "Authorized staff or verified leader insert team"
on public.teams for insert
to authenticated
with check (
  (select public.auth_has_role(array['admin'::text]))
  or (select public.auth_has_role(array['coordinator'::text]))
  or (
    (select public.auth_email_is_verified())
    and coalesce(checked_in, false) = false
    and coalesce(problem_statement_locked, false) = false
    and coalesce(certificate_status, 'pending'::text) = 'pending'::text
    and submitted_at is null
    and coalesce(registration_edit_unlocked, false) = false
    and coalesce(addon_fee_amount, 0) = 0
    and coalesce(payment_status, 'pending'::text) = 'pending'::text
    and pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''::text))) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  )
);

-- 6. storage.objects: leader submission read/upload require verified email
drop policy if exists "Authenticated upload submissions" on storage.objects;
create policy "Authenticated upload submissions"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'submissions'::text
  and (
    (select public.auth_has_role(array['admin'::text, 'coordinator'::text]))
    or (
      (select public.auth_email_is_verified())
      and exists (
        select 1 from public.event_config ec
        where ec.id = 'default'::text and coalesce(ec.project_submission_enabled, false) = true
      )
      and exists (
        select 1 from public.teams t
        where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''::text))) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
          and coalesce(t.checked_in, false) = true
          and objects.name like (t.team_id || '/%'::text)
      )
    )
  )
);

drop policy if exists "Leader read own submissions" on storage.objects;
create policy "Leader read own submissions"
on storage.objects for select
to authenticated
using (
  bucket_id = 'submissions'::text
  and (select public.auth_email_is_verified())
  and exists (
    select 1 from public.teams t
    where pg_catalog.lower(pg_catalog.btrim(t.leader_email)) = pg_catalog.lower(pg_catalog.btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
      and objects.name like (t.team_id || '/%'::text)
  )
);

-- 7. Pin explicit safe search_path on privileged SECURITY DEFINER RPCs
alter function public.delete_team_registration(text) set search_path = pg_catalog, public, pg_temp;
alter function public.get_active_sessions(integer) set search_path = pg_catalog, public, pg_temp;
alter function public.send_user_ping(text, text, text, text, integer, text) set search_path = pg_catalog, public, pg_temp;
alter function public.set_registration_edit_access(text, boolean) set search_path = pg_catalog, public, pg_temp;
alter function public.set_team_payment_status(text, text, text) set search_path = pg_catalog, public, pg_temp;
