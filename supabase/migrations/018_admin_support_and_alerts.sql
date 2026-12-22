-- ============================================================================
-- Migration 018: Two-Way Admin Support Tickets & Event Alert Infrastructure
-- ============================================================================
-- Additive, idempotent migration (run in Supabase SQL Editor).
-- Supports:
--   1. Participant/visitor issues & change requests stored in support_tickets
--      with immediate Admin confirmation email + Reply-To + user receipt email.
--   2. Organizer Desk Support Inbox with replies emailed to user AND delivered
--      live via public.user_pings if the user is currently online.
--   3. Strict RLS & SECURITY DEFINER RPCs (search_path = pg_catalog, public, pg_temp).
--      Direct client INSERT/UPDATE/DELETE is blocked; all writes go through the
--      rate-limited admin-comms Edge Function (service_role).
-- ============================================================================

create table if not exists public.support_tickets (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  ticket_code text not null unique check (ticket_code ~ '^SUP-[A-Z0-9]{4}-[A-Z0-9]{4}$'),
  user_id uuid references auth.users(id) on delete set null,
  reporter_email text not null check (length(reporter_email) between 5 and 254),
  reporter_name text not null default 'Participant' check (length(reporter_name) <= 120),
  team_id text check (team_id is null or length(team_id) <= 40),
  category text not null default 'other'
    check (category in ('registration', 'payment', 'pass', 'technical', 'change_request', 'other')),
  urgency text not null default 'normal'
    check (urgency in ('low', 'normal', 'high', 'urgent')),
  subject text not null check (length(subject) between 3 and 160),
  message text not null check (length(message) between 5 and 4000),
  page_context text not null default 'home' check (length(page_context) <= 40),
  status text not null default 'open'
    check (status in ('open', 'in_progress', 'answered', 'resolved', 'closed')),
  admin_reply text check (admin_reply is null or length(admin_reply) <= 4000),
  replied_by text,
  replied_at timestamptz,
  admin_email_sent boolean not null default false,
  admin_email_error text check (admin_email_error is null or length(admin_email_error) <= 300),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create index if not exists idx_support_tickets_status_created
  on public.support_tickets (status, created_at desc);

create index if not exists idx_support_tickets_reporter_email_norm
  on public.support_tickets (pg_catalog.lower(pg_catalog.btrim(reporter_email)), created_at desc);

create index if not exists idx_support_tickets_user_id
  on public.support_tickets (user_id)
  where user_id is not null;

alter table public.support_tickets enable row level security;

revoke all on public.support_tickets from public, anon, authenticated;
grant select on public.support_tickets to authenticated;
grant all on public.support_tickets to service_role;

drop policy if exists "Users read own support tickets" on public.support_tickets;
create policy "Users read own support tickets"
  on public.support_tickets
  for select
  to authenticated
  using (
    pg_catalog.lower(pg_catalog.btrim(reporter_email))
      = pg_catalog.lower(pg_catalog.btrim(coalesce((select auth.jwt()) ->> 'email', '')))
    or public.auth_has_role(array['admin'::text, 'coordinator'::text])
  );

-- 1. Signed-in participant reads their own tickets + admin replies
create or replace function public.get_my_support_tickets()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_items jsonb := '[]'::jsonb;
begin
  if v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'tickets', '[]'::jsonb);
  end if;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', t.id,
    'ticketCode', t.ticket_code,
    'reporterEmail', t.reporter_email,
    'reporterName', t.reporter_name,
    'teamId', t.team_id,
    'category', t.category,
    'urgency', t.urgency,
    'subject', t.subject,
    'message', t.message,
    'pageContext', t.page_context,
    'status', t.status,
    'adminReply', t.admin_reply,
    'repliedBy', t.replied_by,
    'repliedAt', t.replied_at,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  ) order by t.created_at desc), '[]'::jsonb)
  into v_items
  from (
    select *
    from public.support_tickets st
    where pg_catalog.lower(pg_catalog.btrim(st.reporter_email)) = v_email
    order by st.created_at desc
    limit 50
  ) t;

  return pg_catalog.jsonb_build_object('ok', true, 'tickets', v_items);
end;
$$;

-- 2. Admin / Coordinator lists all support tickets for Organizer Inbox
create or replace function public.list_support_tickets(
  p_status text default 'all',
  p_limit integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_status text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_status, 'all')));
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500));
  v_items jsonb := '[]'::jsonb;
  v_open integer := 0;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text]) then
    raise exception 'UNAUTHORIZED: Only Admin or Coordinator can view the support inbox.'
      using errcode = '42501';
  end if;

  select count(*)::integer
    into v_open
    from public.support_tickets st
    where st.status in ('open', 'in_progress');

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', t.id,
    'ticketCode', t.ticket_code,
    'reporterEmail', t.reporter_email,
    'reporterName', t.reporter_name,
    'teamId', t.team_id,
    'category', t.category,
    'urgency', t.urgency,
    'subject', t.subject,
    'message', t.message,
    'pageContext', t.page_context,
    'status', t.status,
    'adminReply', t.admin_reply,
    'repliedBy', t.replied_by,
    'repliedAt', t.replied_at,
    'adminEmailSent', t.admin_email_sent,
    'adminEmailError', t.admin_email_error,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at
  ) order by
    case t.status when 'open' then 0 when 'in_progress' then 1 when 'answered' then 2 else 3 end asc,
    case t.urgency when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end asc,
    t.created_at desc
  ), '[]'::jsonb)
  into v_items
  from (
    select *
    from public.support_tickets st
    where (
      v_status = 'all'
      or st.status = v_status
    )
    order by st.created_at desc
    limit v_limit
  ) t;

  return pg_catalog.jsonb_build_object('ok', true, 'openCount', v_open, 'tickets', v_items);
end;
$$;

-- 3. Lightweight open-ticket badge count for Organizer Desk header
create or replace function public.get_support_ticket_badge()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_open integer := 0;
  v_urgent integer := 0;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text]) then
    raise exception 'UNAUTHORIZED: Only Admin or Coordinator can query support ticket count.'
      using errcode = '42501';
  end if;

  select
    count(*) filter (where st.status in ('open', 'in_progress'))::integer,
    count(*) filter (where st.status in ('open', 'in_progress') and st.urgency = 'urgent')::integer
  into v_open, v_urgent
  from public.support_tickets st;

  return pg_catalog.jsonb_build_object('ok', true, 'openCount', v_open, 'urgentCount', v_urgent);
end;
$$;

revoke execute on function public.get_my_support_tickets() from public, anon;
grant execute on function public.get_my_support_tickets() to authenticated, service_role;

revoke execute on function public.list_support_tickets(text, integer) from public, anon;
grant execute on function public.list_support_tickets(text, integer) to authenticated, service_role;

revoke execute on function public.get_support_ticket_badge() from public, anon;
grant execute on function public.get_support_ticket_badge() to authenticated, service_role;

notify pgrst, 'reload schema';
