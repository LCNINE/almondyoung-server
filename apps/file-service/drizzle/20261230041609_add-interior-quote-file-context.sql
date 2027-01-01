INSERT INTO "file_contexts" (
  "id", "name", "description", "allow_public", "allow_private",
  "allowed_mime_types", "max_file_size", "path_prefix", "is_active"
) VALUES
  (
    'interior-quote-file', 'Interior Quote File', '인테리어 견적 신청 자료(사진·영상·도면·임대차계약서)',
    false, true,
    '["image/jpeg","image/png","image/webp","image/heic","image/heif","video/mp4","video/quicktime","video/webm","application/pdf"]'::jsonb,
    209715200, 'interior/quotes', true
  )
ON CONFLICT ("id") DO UPDATE SET
  "allow_public" = EXCLUDED."allow_public",
  "allow_private" = EXCLUDED."allow_private",
  "allowed_mime_types" = EXCLUDED."allowed_mime_types",
  "max_file_size" = EXCLUDED."max_file_size",
  "path_prefix" = EXCLUDED."path_prefix",
  "is_active" = EXCLUDED."is_active";
