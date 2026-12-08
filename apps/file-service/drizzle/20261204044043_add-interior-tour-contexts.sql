INSERT INTO "file_contexts" (
  "id", "name", "description", "allow_public", "allow_private",
  "allowed_mime_types", "max_file_size", "path_prefix", "is_active"
) VALUES
  (
    'interior-tour-photo', 'Interior Tour Photo', '인테리어 둘러보기 매장 사진',
    true, false, '["image/*"]'::jsonb, 10485760, 'interior/photos', true
  ),
  (
    'interior-tour-model', 'Interior Tour Model', '인테리어 둘러보기 3D 모델(GLB)',
    true, false, '["model/gltf-binary"]'::jsonb, 31457280, 'interior/models', true
  )
ON CONFLICT ("id") DO UPDATE SET
  "allow_public" = EXCLUDED."allow_public",
  "allow_private" = EXCLUDED."allow_private",
  "allowed_mime_types" = EXCLUDED."allowed_mime_types",
  "max_file_size" = EXCLUDED."max_file_size",
  "path_prefix" = EXCLUDED."path_prefix",
  "is_active" = EXCLUDED."is_active",
  "updated_at" = now();
