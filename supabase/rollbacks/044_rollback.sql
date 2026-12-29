-- Rollback for Migration 044: removes triggers, RPCs, security_alerts table, and added columns
drop function if exists public.acknowledge_security_alert(uuid);
drop function if exists public.list_security_alerts(boolean, integer);
drop function if exists public.set_security_lockdown(boolean, text, text);
drop function if exists public.restore_team_registration(text);
drop function if exists public.soft_delete_team_registration(text, text);

drop trigger if exists trg_audit_event_config_security on public.event_config;
drop function if exists public.audit_event_config_security_change();

drop trigger if exists trg_audit_organizer_access on public.organizer_access;
drop function if exists public.audit_organizer_access_change();

drop trigger if exists trg_protect_last_admin on public.organizer_access;
drop function if exists public.protect_last_admin_access();

drop trigger if exists trg_prevent_bulk_team_delete on public.teams;
drop function if exists public.prevent_bulk_team_delete();

drop trigger if exists trg_prevent_mass_team_update on public.teams;
drop function if exists public.prevent_mass_team_update();

drop trigger if exists trg_no_truncate_multi_judge_scores on public.multi_judge_scores;
drop trigger if exists trg_no_truncate_judge_scores on public.judge_scores;
drop trigger if exists trg_no_truncate_problem_statements on public.problem_statements;
drop trigger if exists trg_no_truncate_event_config on public.event_config;
drop trigger if exists trg_no_truncate_organizer_access on public.organizer_access;
drop trigger if exists trg_no_truncate_teams on public.teams;
drop function if exists public.prevent_core_table_truncate();

drop trigger if exists trg_active_team_mentor_requests on public.mentor_requests;
drop trigger if exists trg_active_team_multi_judge_scores on public.multi_judge_scores;
drop trigger if exists trg_active_team_judge_scores on public.judge_scores;
drop function if exists public.enforce_active_team_reference();

drop trigger if exists trg_lockdown_mentor_requests on public.mentor_requests;
drop trigger if exists trg_lockdown_announcements on public.announcements;
drop trigger if exists trg_lockdown_multi_judge_scores on public.multi_judge_scores;
drop trigger if exists trg_lockdown_judge_scores on public.judge_scores;
drop trigger if exists trg_lockdown_problem_statements on public.problem_statements;
drop trigger if exists trg_lockdown_teams_ins_del on public.teams;
drop function if exists public.enforce_lockdown_non_admin();

drop trigger if exists trg_enforce_teams_update_columns on public.teams;
drop function if exists public.enforce_teams_update_columns();

drop trigger if exists trg_security_alerts_no_truncate on public.security_alerts;
drop trigger if exists trg_security_alerts_no_tamper on public.security_alerts;
drop function if exists public.prevent_security_alert_tampering();
drop table if exists public.security_alerts;

drop function if exists public.auth_current_staff_role();
drop function if exists public.is_security_lockdown_active();

drop index if exists idx_teams_active_not_deleted;
alter table public.event_config
  drop column if exists security_lockdown,
  drop column if exists security_lockdown_reason,
  drop column if exists security_lockdown_at,
  drop column if exists security_lockdown_by;

alter table public.teams
  drop column if exists deleted_at,
  drop column if exists deleted_by,
  drop column if exists deletion_reason;

-- Restores Migration 043-hardened delete_team_registration(text)
create or replace function public.delete_team_registration(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := upper(trim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'message', 'Admin permission required to delete a registration.');
  end if;
  if v_team_id = '' then
    return jsonb_build_object('ok', false, 'message', 'Valid Team ID is required.');
  end if;
  select * into v_team from public.teams where upper(team_id) = v_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Registration not found.');
  end if;
  delete from public.multi_judge_scores where upper(team_id) = v_team_id;
  delete from public.judge_scores where upper(team_id) = v_team_id;
  delete from public.mentor_requests where upper(team_id) = v_team_id;
  delete from public.email_dispatch_log where upper(team_id) = v_team_id;
  delete from public.teams where team_id = v_team.team_id;
  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (coalesce(nullif(v_admin_email, ''), 'admin'), 'admin', 'TEAM_REGISTRATION_DELETED', 'team', v_team.team_id,
    jsonb_build_object('team_name', v_team.team_name, 'leader_email', v_team.leader_email, 'college', v_team.college));
  return jsonb_build_object('ok', true, 'deletedTeamId', v_team.team_id, 'paymentUrl', v_team.payment_screenshot_url,
    'idCardUrl', v_team.college_id_card_url, 'message', 'Registration "' || v_team.team_name || '" (' || v_team.team_id || ') deleted permanently.');
end;
$$;
