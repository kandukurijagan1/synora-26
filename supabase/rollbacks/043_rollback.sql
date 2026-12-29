-- ============================================================================
-- Complete Rollback for Migration 043
-- Restores the exact pre-043 policy expressions and `search_path = public`.
-- ============================================================================

drop policy if exists "Users read own access row" on public.organizer_access;
create policy "Users read own access row"
on public.organizer_access for select
to authenticated
using (
  (email = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
  or (select auth_has_role(array['admin'::text]))
);

drop policy if exists "Leader reads own or staff reads all feedback" on public.event_feedback;
create policy "Leader reads own or staff reads all feedback"
on public.event_feedback for select
to authenticated
using (
  (lower(btrim(submitted_by_email)) = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
  or (select auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]))
);

drop policy if exists "Judge reads own or staff reads all scores" on public.multi_judge_scores;
create policy "Judge reads own or staff reads all scores"
on public.multi_judge_scores for select
to authenticated
using (
  (lower(judge_email) = lower(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text)))
  or (select auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]))
);

drop policy if exists "Admin or unlocked owner updates score" on public.multi_judge_scores;
create policy "Admin or unlocked owner updates score"
on public.multi_judge_scores for update
to authenticated
using (
  (select auth_has_role(array['admin'::text]))
  or (
    (lower(btrim(judge_email)) = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
    and (locked = false)
  )
)
with check (
  (select auth_has_role(array['admin'::text]))
  or (
    (select auth_has_role(array['judge'::text]))
    and (lower(btrim(judge_email)) = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
  )
);

drop policy if exists "Users read own support tickets" on public.support_tickets;
create policy "Users read own support tickets"
on public.support_tickets for select
to authenticated
using (
  (lower(btrim(reporter_email)) = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
  or (select auth_has_role(array['admin'::text, 'coordinator'::text]))
);

drop policy if exists "Authorized staff or verified leader insert team" on public.teams;
create policy "Authorized staff or verified leader insert team"
on public.teams for insert
to authenticated
with check (
  (select auth_has_role(array['admin'::text]))
  or (select auth_has_role(array['coordinator'::text]))
  or (
    (coalesce(checked_in, false) = false)
    and (coalesce(problem_statement_locked, false) = false)
    and (coalesce(certificate_status, 'pending'::text) = 'pending'::text)
    and (submitted_at is null)
    and (coalesce(registration_edit_unlocked, false) = false)
    and (coalesce(addon_fee_amount, 0) = 0)
    and (coalesce(payment_status, 'pending'::text) = 'pending'::text)
    and (lower(btrim(coalesce(leader_email, ''::text))) = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
  )
);

drop policy if exists "Authenticated upload submissions" on storage.objects;
create policy "Authenticated upload submissions"
on storage.objects for insert
to authenticated
with check (
  (bucket_id = 'submissions'::text)
  and (
    auth_has_role(array['admin'::text, 'coordinator'::text])
    or (
      (exists (
        select 1 from event_config ec
        where (ec.id = 'default'::text) and (coalesce(ec.project_submission_enabled, false) = true)
      ))
      and (exists (
        select 1 from teams t
        where (lower(btrim(coalesce(t.leader_email, ''::text))) = lower(btrim(coalesce(((select auth.jwt()) ->> 'email'::text), ''::text))))
          and (coalesce(t.checked_in, false) = true)
          and (objects.name ~~ (t.team_id || '/%'::text))
      ))
    )
  )
);

drop policy if exists "Leader read own submissions" on storage.objects;
create policy "Leader read own submissions"
on storage.objects for select
to authenticated
using (
  (bucket_id = 'submissions'::text)
  and (exists (
    select 1 from teams t
    where (lower(t.leader_email) = lower(coalesce((auth.jwt() ->> 'email'::text), ''::text)))
      and (objects.name ~~ (t.team_id || '/%'::text))
  ))
);

alter function public.delete_team_registration(text) set search_path = public;
alter function public.get_active_sessions(integer) set search_path = public;
alter function public.send_user_ping(text, text, text, text, integer, text) set search_path = public;
alter function public.set_registration_edit_access(text, boolean) set search_path = public;
alter function public.set_team_payment_status(text, text, text) set search_path = public;
