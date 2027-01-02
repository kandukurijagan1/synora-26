-- Migration 048: Hardened Certificate Issuance RPC, Immutable Dispatch Log & Paid-External Rule
-- Strictly additive & non-destructive. Safe to run on staging first, then production.
--
-- Security guarantees:
--   - public.email_dispatch_log becomes strictly append-only (no UPDATE / DELETE / TRUNCATE).
--   - public.issue_team_certificate() enforces server-side RBAC (admin / verifier only),
--     emergency lockdown check, soft-delete rejection, feedback gate, and immutable audit trail.
--   - External paid exception is enforced strictly on the backend: requires checked_in = true,
--     college_type = 'external', payment_status = 'verified', total_fee > 0, and non-empty txn_id.
--     Unpaid external teams, internal teams missing rounds, and deleted teams are rejected.

-- 1. Make public.email_dispatch_log strictly append-only (cannot erase email dispatch evidence)
alter table public.email_dispatch_log enable row level security;

create or replace function public.prevent_email_dispatch_log_tampering()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  raise exception 'IMMUTABLE_DISPATCH_LOG: email_dispatch_log records cannot be modified, deleted, or truncated.'
    using errcode = '42501';
end;
$$;

revoke all on function public.prevent_email_dispatch_log_tampering() from public, anon, authenticated;

drop trigger if exists trg_email_dispatch_log_no_tamper on public.email_dispatch_log;
create trigger trg_email_dispatch_log_no_tamper
  before update or delete on public.email_dispatch_log
  for each row execute function public.prevent_email_dispatch_log_tampering();

drop trigger if exists trg_email_dispatch_log_no_truncate on public.email_dispatch_log;
create trigger trg_email_dispatch_log_no_truncate
  before truncate on public.email_dispatch_log
  for each statement execute function public.prevent_email_dispatch_log_tampering();

-- 2. Audited server-side certificate issuance RPC (admin / verifier only)
create or replace function public.issue_team_certificate(
  p_team_id text,
  p_allow_ineligible boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_role text := public.auth_current_staff_role();
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team record;
  v_feedback_required boolean := false;
  v_has_feedback boolean := false;
  v_standard_eligible boolean := false;
  v_ext_paid_eligible boolean := false;
  v_allow_override boolean := false;
  v_action text := 'CERT_ISSUED';
begin
  if not public.auth_has_role(array['admin', 'verifier']) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values (
      'high',
      'unauthorized_cert_issue',
      nullif(v_actor, ''),
      coalesce(v_role, 'non_staff'),
      'teams',
      nullif(v_team_id, ''),
      'Blocked unauthorized issue_team_certificate attempt.'
    );
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin or Verifier permission required.');
  end if;

  if public.is_security_lockdown_active() and not v_is_admin then
    return jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency lockdown is active.');
  end if;

  if v_team_id = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TEAM', 'message', 'Valid teamId is required.');
  end if;

  select t.team_id, t.college_type, t.checked_in, t.problem_statement_locked,
         t.payment_status, t.total_fee, t.txn_id, t.certificate_status, t.deleted_at
  into v_team
  from public.teams t
  where t.team_id = v_team_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team not found.');
  end if;

  if v_team.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'SOFT_DELETED', 'message', 'Cannot issue certificate for a deleted team.');
  end if;

  v_allow_override := v_is_admin and coalesce(p_allow_ineligible, false);
  v_standard_eligible := coalesce(v_team.checked_in, false) and coalesce(v_team.problem_statement_locked, false);
  v_ext_paid_eligible :=
    pg_catalog.lower(coalesce(v_team.college_type, 'external')) = 'external'
    and coalesce(v_team.checked_in, false)
    and pg_catalog.lower(coalesce(v_team.payment_status, 'pending')) = 'verified'
    and coalesce(v_team.total_fee, 0) > 0
    and nullif(pg_catalog.btrim(coalesce(v_team.txn_id, '')), '') is not null;

  if not (v_standard_eligible or v_ext_paid_eligible or v_allow_override) then
    return jsonb_build_object('ok', false, 'code', 'NOT_ELIGIBLE', 'message', 'Team does not meet certificate eligibility requirements.');
  end if;

  select coalesce(ec.feedback_required_for_certificates, false)
  into v_feedback_required
  from public.event_config ec
  where ec.id = 'default'::text;

  if v_feedback_required and not v_allow_override then
    select exists (
      select 1 from public.event_feedback ef where ef.team_id = v_team_id
    ) into v_has_feedback;
    if not v_has_feedback then
      return jsonb_build_object('ok', false, 'code', 'FEEDBACK_REQUIRED', 'message', 'Event feedback is required before releasing this certificate.');
    end if;
  end if;

  update public.teams
  set certificate_status = 'issued'
  where team_id = v_team_id;

  if not v_standard_eligible and v_ext_paid_eligible then
    v_action := 'CERT_ISSUED_EXT_PAID';
  elsif not v_standard_eligible and v_allow_override then
    v_action := 'CERT_ISSUED_OVERRIDE';
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values (
      'warning',
      'cert_admin_override',
      v_actor,
      v_role,
      'teams',
      v_team_id,
      'Admin override used to issue certificate for ' || v_team_id
    );
  end if;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_actor,
    coalesce(v_role, 'staff'),
    v_action,
    'teams',
    v_team_id,
    jsonb_build_object(
      'standardEligible', v_standard_eligible,
      'externalPaidEligible', v_ext_paid_eligible,
      'adminOverride', v_allow_override and not (v_standard_eligible or v_ext_paid_eligible)
    )
  );

  return jsonb_build_object(
    'ok', true,
    'teamId', v_team_id,
    'certificateStatus', 'issued',
    'path', case
      when v_standard_eligible then 'standard'
      when v_ext_paid_eligible then 'ext_paid'
      else 'override'
    end
  );
end;
$$;

revoke all on function public.issue_team_certificate(text, boolean) from public, anon;
grant execute on function public.issue_team_certificate(text, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
