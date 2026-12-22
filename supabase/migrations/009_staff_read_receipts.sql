-- ============================================================================
-- MIGRATION 009: STAFF READ POLICY FOR PRIVATE RECEIPTS & ID CARDS BUCKET
-- Allows authenticated Admin / Coordinator / Verifier staff to generate
-- short-lived signed URLs for private payment receipts and SIMATS ID cards.
-- Anonymous users and participants remain completely blocked.
-- ============================================================================

update storage.buckets
set public = false
where id in ('receipts', 'submissions');

drop policy if exists "Staff read private receipts" on storage.objects;
create policy "Staff read private receipts"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'receipts'
  and public.auth_has_role(array['admin', 'coordinator', 'verifier'])
);
