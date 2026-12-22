-- ============================================================================
-- MIGRATION 008: COMPLETE ADMIN TEAM REGISTRATION DELETION
-- Provides an atomic, audited, Admin-only RPC to permanently remove a team
-- registration and all dependent records (scores, mentor requests, email logs).
-- Also allows Admins to delete orphaned files from private Storage buckets.
-- ============================================================================

create or replace function public.delete_team_registration(
  p_team_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := upper(trim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object(
      'ok', false,
      'message', 'Admin permission required to delete a registration.'
    );
  end if;

  if v_team_id = '' then
    return jsonb_build_object('ok', false, 'message', 'Valid Team ID is required.');
  end if;

  select * into v_team
  from public.teams
  where upper(team_id) = v_team_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Registration not found.');
  end if;

  -- Delete dependent rows cleanly (safe even where FK cascade is absent)
  delete from public.multi_judge_scores where upper(team_id) = v_team_id;
  delete from public.judge_scores where upper(team_id) = v_team_id;
  delete from public.mentor_requests where upper(team_id) = v_team_id;
  delete from public.email_dispatch_log where upper(team_id) = v_team_id;

  delete from public.teams where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    coalesce(nullif(v_admin_email, ''), 'admin'),
    'admin',
    'TEAM_REGISTRATION_DELETED',
    'team',
    v_team.team_id,
    jsonb_build_object(
      'team_name', v_team.team_name,
      'leader_email', v_team.leader_email,
      'college', v_team.college
    )
  );

  return jsonb_build_object(
    'ok', true,
    'deletedTeamId', v_team.team_id,
    'paymentUrl', v_team.payment_screenshot_url,
    'idCardUrl', v_team.college_id_card_url,
    'message', 'Registration "' || v_team.team_name || '" (' || v_team.team_id || ') deleted permanently.'
  );
end;
$$;

revoke execute on function public.delete_team_registration(text) from public, anon;
grant execute on function public.delete_team_registration(text) to authenticated, service_role;

-- Allow Admins to delete private Storage objects when removing a team registration
drop policy if exists "Admin delete receipts and submissions" on storage.objects;
create policy "Admin delete receipts and submissions" on storage.objects for delete to authenticated
  using (
    bucket_id in ('receipts', 'submissions')
    and public.auth_has_role(array['admin'])
  );
