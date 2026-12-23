-- 2026-12-23 (user): COA file storage (bucket coa-gc-documents) - upload and delete only for a logged-in
-- @himalayaterpene.com user. Before, anyone could do both without logging in.
-- Reading is unchanged: the bucket is public, so COA links already sent to customers keep opening.
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name coa_storage_company_logins_only). Do not run it again.
alter policy coa_gc_documents_insert on storage.objects to authenticated
  with check (bucket_id = 'coa-gc-documents' and ((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
alter policy coa_gc_documents_delete on storage.objects to authenticated
  using (bucket_id = 'coa-gc-documents' and ((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
