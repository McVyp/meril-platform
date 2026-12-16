\set q 'ramen'

-- use a stored embedding as the query vector
SELECT embedding::text AS qvec FROM "Video" WHERE embedding IS NOT NULL LIMIT 1 \gset

\echo '=== keyword search (pg_trgm) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id FROM "Video"
WHERE status = 'READY'
  AND (:'q' <% title OR :'q' <% description)
ORDER BY GREATEST(
  word_similarity(:'q', title),
  0.5 * word_similarity(:'q', coalesce(description, ''))
) DESC, "createdAt" DESC
LIMIT 50;

\echo '=== semantic search (pgvector, as in the gateway) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, 1 - (embedding <=> :'qvec'::vector) AS sim
FROM "Video"
WHERE status = 'READY'
  AND embedding IS NOT NULL
  AND embedding <=> :'qvec'::vector < 0.7
ORDER BY embedding <=> :'qvec'::vector
LIMIT 50;

\echo '=== recommender nearest (pgvector) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, 1 - (embedding <=> :'qvec'::vector) AS score
FROM "Video"
WHERE status = 'READY' AND embedding IS NOT NULL
  AND id <> ALL('{}'::text[])
ORDER BY embedding <=> :'qvec'::vector
LIMIT 20;

\echo '=== latest feed / recommended fallback ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id FROM "Video"
WHERE status = 'READY'
ORDER BY "createdAt" DESC
LIMIT 20;