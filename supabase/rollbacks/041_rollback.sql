-- ============================================================================
-- Rollback for Migration 041: Pre-Event Firebase Auth Onboarding & Readiness
-- ============================================================================

drop function if exists public.get_auth_onboarding_readiness(text, text, integer, integer);
drop function if exists public.confirm_my_auth_onboarding();
drop function if exists public.record_auth_onboarding_server(text, text, text, text, text);
drop table if exists public.auth_onboarding_status;

notify pgrst, 'reload schema';
