-- ============================================================================
-- MIGRATION 005: VERIFIED GOOGLE-EMAIL REGISTRATION ENFORCEMENT
-- Requires registration INSERTs into public.teams to come from an authenticated
-- Supabase Auth (Google OAuth) session whose verified email matches leader_email.
-- Admins/coordinators retain manual import rights via "Staff insert teams".
-- ============================================================================

revoke insert on public.teams from anon;

drop policy if exists "Public register pending team" on public.teams;
drop policy if exists "Verified leader register pending team" on public.teams;

create policy "Verified leader register pending team"
on public.teams
for insert
to authenticated
with check (
  coalesce(checked_in, false) = false
  and coalesce(problem_statement_locked, false) = false
  and coalesce(certificate_status, 'pending') = 'pending'
  and submitted_at is null
  and lower(trim(coalesce(leader_email, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
);
