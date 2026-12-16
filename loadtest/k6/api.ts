// load test for search and recommendations.
// random client IPs, so the per-IP rate limit doesn't block k6.

import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";
import { SharedArray } from "k6/data";
import type { Options } from "k6/options";
// @ts-ignore: no types for URL imports
import { textSummary } from "https://jslib.k6.io/k6-summary/0.1.0/index.js";

interface Stage {
  target: number;
  duration: string;
}

const BASE: string = __ENV.BASE_URL || "http://localhost:4000";
const SECRET: string = __ENV.PROXY_SECRET || "";
const SEARCH_RPS = Number(__ENV.SEARCH_RPS || 100);
const REC_RPS = Number(__ENV.REC_RPS || 100);
const HOLD: string = __ENV.HOLD || "2m";

const sessions: string[] = new SharedArray("sessions", (): string[] =>
  JSON.parse(open("../data/sessions.json")),
);
const queries: string[] = new SharedArray("queries", (): string[] =>
  JSON.parse(open("../data/queries.json")),
);

const searchHybrid = new Counter("search_mode_hybrid");
const searchKeyword = new Counter("search_mode_keyword");
const recFromRecommender = new Counter("recommended_source_recommender");
const recFallback = new Counter("recommended_source_fallback");

function stages(target: number): Stage[] {
  return [
    { target: Math.ceil(target / 2), duration: "30s" },
    { target, duration: "30s" },
    { target, duration: HOLD },
    { target: 0, duration: "15s" },
  ];
}

export const options: Options = {
  scenarios: {
    search: {
      executor: "ramping-arrival-rate",
      exec: "search",
      startRate: 5,
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 500,
      stages: stages(SEARCH_RPS),
    },
    recommended: {
      executor: "ramping-arrival-rate",
      exec: "recommended",
      startRate: 5,
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 500,
      stages: stages(REC_RPS),
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{endpoint:search}": ["p(95)<500"],
    "http_req_duration{endpoint:recommended}": ["p(95)<300"],
  },
  summaryTrendStats: ["avg", "p(50)", "p(95)", "p(99)", "max"],
};

const pick = (xs: string[]): string =>
  xs[Math.floor(Math.random() * xs.length)];
const octet = (): number => Math.floor(Math.random() * 254) + 1;

function headers(): Record<string, string> {
  return {
    "x-proxy-secret": SECRET,
    "x-client-ip": `10.${octet()}.${octet()}.${octet()}`,
  };
}

export function setup(): void {
  if (!SECRET) {
    console.warn(
      "PROXY_SECRET not set: every request shares one IP and the rate limit will return 429s",
    );
  }
  const res = http.get(`${BASE}/health`);
  if (res.status !== 200)
    throw new Error(
      `gateway not healthy at ${BASE}: ${res.status} ${res.body}`,
    );
}

export function search(): void {
  const q = encodeURIComponent(pick(queries));
  const res = http.get(`${BASE}/api/videos/search?q=${q}`, {
    headers: headers(),
    tags: { endpoint: "search", name: "GET /api/videos/search" },
  });
  check(res, { "search 200": (r) => r.status === 200 });
  if (res.status === 200) {
    if (res.json("mode") === "hybrid") searchHybrid.add(1);
    else searchKeyword.add(1);
  }
}

export function recommended(): void {
  const res = http.get(
    `${BASE}/api/videos/recommended?sessionId=${pick(sessions)}`,
    {
      headers: headers(),
      tags: { endpoint: "recommended", name: "GET /api/videos/recommended" },
    },
  );
  check(res, { "recommended 200": (r) => r.status === 200 });
  if (res.status === 200) {
    if (res.json("source") === "recommender") recFromRecommender.add(1);
    else recFallback.add(1);
  }
}

export function handleSummary(data: unknown): Record<string, string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return {
    stdout: textSummary(data, { indent: " ", enableColors: true }),
    [`loadtest/results/api-${stamp}.json`]: JSON.stringify(data, null, 2),
  };
}
