-- 2026-12-17: "Term Card Attachment" can be a per-customer required dispatch
-- document (like COA / Supplier Portal), attached at Dispatch Step 8.
-- Every customer starts as not required.
alter table public.customers
  add column if not exists req_doc_term_card boolean not null default false;
