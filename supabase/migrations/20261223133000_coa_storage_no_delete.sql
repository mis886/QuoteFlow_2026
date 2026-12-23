-- 2026-12-23 (user): COA PDFs must never be deleted from storage. No login can delete a file in
-- coa-gc-documents any more (no DELETE policy = refused). "Remove" in Stock Summary only clears the
-- lot's coa_file / coa_url and is not affected. Upload and reading are unchanged.
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name coa_storage_no_delete). Do not run it again.
drop policy if exists coa_gc_documents_delete on storage.objects;
