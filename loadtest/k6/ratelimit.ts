import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";
import type { Options } from "k6/options";

interface SetupData {
  ip: string;
}

const BASE: string = __ENV.BASE_URL || "http://localhost:4000";
const SECRET: string = __ENV.PROXY_SECRET || "";

const ok = new Counter("status_200");
const limited = new Counter("status_429");

export const options: Options = {
  scenarios: {
    flood: {
      executor: "shared-iterations",
      vus: 10,
      iterations: 80,
      maxDuration: "30s",
    },
  },
  thresholds: {
    status_200: ["count==60"],
    status_429: ["count==20"],
  },
};

const octet = (): number => Math.floor(Math.random() * 254) + 1;

export function setup(): SetupData {
  return { ip: `10.250.${octet()}.${octet()}` };
}

export default function (data: SetupData): void {
  const res = http.get(`${BASE}/api/videos/search?q=ramen`, {
    headers: { "x-proxy-secret": SECRET, "x-client-ip": data.ip },
    responseCallback: http.expectedStatuses(200, 429),
  });
  if (res.status === 200) ok.add(1);
  if (res.status === 429) limited.add(1);
  check(res, { "200 or 429": (r) => r.status === 200 || r.status === 429 });
}
