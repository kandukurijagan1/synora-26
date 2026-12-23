-- ============================================================================
-- Migration 026: Covering FK Index on event_feedback.submitted_by_user_id
-- ============================================================================
-- Resolves Supabase Performance Advisor lint 0001_unindexed_foreign_keys.
-- Safe, additive, idempotent, zero-downtime.
-- ============================================================================

create index if not exists idx_event_feedback_submitted_by_user_id
  on public.event_feedback (submitted_by_user_id);

analyze public.event_feedback;
