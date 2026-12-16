# Load test

Measures search and the "For You" feed with [k6](https://grafana.com/docs/k6/),
on a separate local database called `meril_load`. Never run it against production.

Every command starts from the repo root.

## 1. Database

```bash
docker compose -f infra/docker-compose.yml up -d postgres redis
docker compose -f infra/docker-compose.yml exec postgres psql -U meril -c "CREATE DATABASE meril_load;"
(cd packages/db && DATABASE_URL=postgresql://meril:meril_dev@localhost:5432/meril_load pnpm prisma migrate deploy)
```

## 2. Services, one terminal each

```bash
cd services/embedder && uv run uvicorn main:app --port 8001
```

```bash
cd services/recommender && DATABASE_URL=postgresql://meril:meril_dev@localhost:5432/meril_load \
  REDIS_URL=redis://localhost:6379 PORT=50051 go run .
```

```bash
cd services/api-gateway && pnpm build && NODE_ENV=production \
  DATABASE_URL=postgresql://meril:meril_dev@localhost:5432/meril_load \
  REDIS_URL=redis://localhost:6379 \
  GATEWAY_PROXY_SECRET=loadtest-secret \
  EMBEDDER_URL=http://localhost:8001 \
  RECOMMENDER_URL=http://localhost:50051 \
  node dist/index.js
```

## 3. Test data

```bash
cd services/api-gateway && DATABASE_URL=postgresql://meril:meril_dev@localhost:5432/meril_load \
  npx tsx src/scripts/seedLoadTest.ts
```

## 4. Run k6

```bash
mkdir -p loadtest/results
K6_WEB_DASHBOARD=true K6_WEB_DASHBOARD_EXPORT=loadtest/results/report.html \
  k6 run -e PROXY_SECRET=loadtest-secret loadtest/k6/api.ts
```

Live graphs: http://localhost:5665

Optional checks:

```bash
k6 run -e PROXY_SECRET=loadtest-secret loadtest/k6/ratelimit.ts
psql "postgresql://meril:meril_dev@localhost:5432/meril_load" -f loadtest/explain.sql
```

## Results

Run locally on an AMD Ryzen 7 5800H (8 cores / 16 threads), WSL2 with 9.7 GB
of memory. All services and k6 ran on the same machine.
10,000 seeded videos, up to 200 requests/s (100 search + 100 recommendations).

**Search**

| Run | DB pool | Embedder threads | p50    | p95    | p99     |
| --- | ------- | ---------------- | ------ | ------ | ------- |
| 1   | 10      | default          | 8.02 s | 9.44 s | 14.11 s |
| 2   | 30      | default          | 5.73 s | 8.72 s | 37.21 s |
| 3   | 30      | 1                | 18 ms  | 74 ms  | 209 ms  |
| 4   | 10      | 1                | 16 ms  | 38 ms  | 65 ms   |

**Recommendations**

| Run | DB pool | Embedder threads | p50    | p95    | p99     |
| --- | ------- | ---------------- | ------ | ------ | ------- |
| 1   | 10      | default          | 4.09 s | 4.94 s | 11.64 s |
| 2   | 30      | default          | 3.09 s | 4.61 s | 43.78 s |
| 3   | 30      | 1                | 8 ms   | 38 ms  | 125 ms  |
| 4   | 10      | 1                | 7 ms   | 14 ms  | 29 ms   |

k6 skipped 6,081 requests in run 1, 4,816 in run 2, and none in runs 3 and 4.
No requests failed in any run.

Settings: `DATABASE_POOL_MAX` on the gateway, `EMBEDDING_THREADS` on the embedder.
Runs 3 and 4 started the embedder with:

```bash
cd services/embedder && EMBEDDING_THREADS=1 uv run uvicorn main:app --port 8001
```

### What I found

Raising the database pool from 10 to 30 barely helped, so the default stays at 10.

`top` showed the real cause: the embedder was using about 12 of 16 CPU threads. Limiting it to one thread per request cut its CPU usage from about 1260% to around 100% (in `top`, 100% is one CPU thread). With the pool back at 10, search p95 went from 9.44 s to 38 ms.
