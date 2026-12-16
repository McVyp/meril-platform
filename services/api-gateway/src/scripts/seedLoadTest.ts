import { randomUUID } from "crypto";
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { db } from "../lib/db";

const VIDEOS = Number(process.env.SEED_VIDEOS ?? 10_000);
const SESSIONS = Number(process.env.SEED_SESSIONS ?? 1_000);
const EMBEDDER_URL = process.env.EMBEDDER_URL ?? "http://localhost:8001";
const NOT_READY_SHARE = 0.05;
const BATCH = 500;
const OUT_DIR = path.resolve(__dirname, "../../../../loadtest/data");

const TOPICS: Record<string, string[]> = {
  cooking: [
    "ramen",
    "curry",
    "sourdough bread",
    "sushi",
    "dumplings",
    "miso soup",
    "tacos",
    "pasta",
  ],
  gaming: [
    "speedrun",
    "boss fight",
    "pixel art game",
    "retro console",
    "co-op raid",
    "strategy game",
  ],
  fitness: [
    "morning yoga",
    "HIIT workout",
    "marathon training",
    "pull-up progression",
    "kettlebell",
    "mobility routine",
  ],
  music: [
    "guitar lesson",
    "piano cover",
    "lo-fi beats",
    "drum groove",
    "synth jam",
    "vocal warmup",
  ],
  travel: [
    "Kyoto temples",
    "Tokyo night walk",
    "Hokkaido ski trip",
    "Osaka street food",
    "Nepal trek",
    "Okinawa beach",
  ],
  tech: [
    "Kubernetes basics",
    "Rust ownership",
    "Postgres indexing",
    "React hooks",
    "Docker networking",
    "Go concurrency",
  ],
  science: [
    "black holes",
    "photosynthesis",
    "quantum computing",
    "volcanoes",
    "DNA replication",
    "ocean currents",
  ],
  diy: [
    "woodworking bench",
    "3D printing",
    "bike repair",
    "garden beds",
    "leather wallet",
    "home lighting",
  ],
  art: [
    "watercolor landscape",
    "digital portrait",
    "ink sketch",
    "oil painting",
    "clay sculpture",
    "calligraphy",
  ],
  animals: [
    "shiba inu",
    "cat behavior",
    "aquarium setup",
    "bird watching",
    "horse training",
    "honey bees",
  ],
};

const TEMPLATES = [
  "How to make {x}",
  "{x} for beginners",
  "{x} in 10 minutes",
  "My first {x}",
  "{x}: tips and common mistakes",
  "Live: {x}",
  "{x} explained",
  "Advanced {x}",
  "A day of {x}",
  "{x} vlog",
  "{x}の基本",
  "初心者向け {x}",
];

const pick = <T>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];
const randInt = (min: number, max: number) =>
  min + Math.floor(Math.random() * (max - min + 1));

async function embed(text: string): Promise<number[]> {
  const res = await fetch(`${EMBEDDER_URL}/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`embedder ${res.status} for "${text}"`);
  return ((await res.json()) as { embedding: number[] }).embedding;
}

// embeds each base title once (a few hundred calls), with limited concurrency
async function embedAll(
  texts: string[],
  concurrency = 8,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let next = 0;
  async function worker() {
    while (next < texts.length) {
      const t = texts[next++];
      out.set(t, `[${(await embed(t)).join(",")}]`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return out;
}

async function insertRows(
  table: string,
  columns: string[],
  casts: string[],
  rows: unknown[][],
) {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const params: unknown[] = [];
    const values = chunk.map((row) => {
      const ph = row.map((v, j) => {
        params.push(v);
        return `$${params.length}${casts[j]}`;
      });
      return `(${ph.join(",")})`;
    });
    const cols = columns.map((c) => `"${c}"`).join(",");
    await db.$executeRawUnsafe(
      `INSERT INTO "${table}" (${cols}) VALUES ${values.join(",")}`,
      ...params,
    );
  }
}

async function main() {
  const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  if (!dbName.endsWith("_load")) {
    throw new Error(
      `refusing to seed "${dbName}": database name must end in _load`,
    );
  }
  console.log(`Seeding ${dbName}: ${VIDEOS} videos, ${SESSIONS} sessions`);

  // wipes all videos first. Only runs on a database ending in "_load".
  await db.$executeRawUnsafe(`TRUNCATE "Interaction", "View", "Video" CASCADE`);

  const bases: { topic: string; subject: string; title: string }[] = [];
  for (const [topic, subjects] of Object.entries(TOPICS)) {
    for (const subject of subjects) {
      for (const t of TEMPLATES)
        bases.push({ topic, subject, title: t.replace("{x}", subject) });
    }
  }
  const started = Date.now();
  const vectors = await embedAll(bases.map((b) => b.title));
  console.log(
    `Embedded ${vectors.size} base titles in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );

  const now = Date.now();
  const videos: {
    id: string;
    topic: string;
    ready: boolean;
    duration: number;
  }[] = [];
  const videoRows: unknown[][] = [];
  for (let i = 0; i < VIDEOS; i++) {
    const b = bases[i % bases.length];
    const id = randomUUID();
    const ready = Math.random() >= NOT_READY_SHARE;
    const duration = randInt(60, 900);
    const n = Math.floor(i / bases.length) + 1;
    videos.push({ id, topic: b.topic, ready, duration });
    videoRows.push([
      id,
      n > 1 ? `${b.title} #${n}` : b.title,
      `A ${b.topic} video about ${b.subject}.`,
      ready ? "READY" : "PROCESSING",
      ready ? `https://example.invalid/hls/${id}/index.m3u8` : null,
      duration,
      vectors.get(b.title)!,
      b.topic,
      new Date(now - randInt(0, 60) * 86_400_000),
    ]);
  }
  await insertRows(
    "Video",
    [
      "id",
      "title",
      "description",
      "status",
      "hlsUrl",
      "duration",
      "embedding",
      "topic",
      "createdAt",
      "updatedAt",
    ],
    ["", "", "", '::"VideoStatus"', "", "", "::vector", "", "", ""],
    videoRows.map((r) => [...r, new Date()]),
  );
  console.log(`Inserted ${videos.length} videos`);

  // guest sessions: each likes 1-2 topics (long watches) and skips a few others
  const readyByTopic = new Map<string, typeof videos>();
  for (const v of videos.filter((v) => v.ready)) {
    readyByTopic.set(v.topic, [...(readyByTopic.get(v.topic) ?? []), v]);
  }
  const topics = [...readyByTopic.keys()];
  const sessions: string[] = [];
  const interactionRows: unknown[][] = [];
  for (let s = 0; s < SESSIONS; s++) {
    const sessionId = randomUUID();
    sessions.push(sessionId);
    const liked = new Set([pick(topics), pick(topics)]);
    const watches = randInt(10, 30);
    for (let k = 0; k < watches; k++) {
      const likes = Math.random() < 0.8;
      const pool = likes
        ? readyByTopic.get(pick([...liked]))!
        : readyByTopic.get(
            pick(topics.filter((t) => !liked.has(t))) ?? pick(topics),
          )!;
      const v = pick(pool);
      const watched = likes
        ? Math.round(v.duration * (0.5 + Math.random() * 0.5))
        : randInt(0, 2);
      interactionRows.push([
        randomUUID(),
        randomUUID(),
        sessionId,
        v.id,
        watched,
        v.duration,
        "loadtest",
        new Date(now - randInt(0, 29) * 86_400_000),
      ]);
    }
  }
  await insertRows(
    "Interaction",
    [
      "id",
      "eventId",
      "sessionId",
      "videoId",
      "watchedDuration",
      "duration",
      "source",
      "occurredAt",
    ],
    ["", "", "", "", "", "", "", ""],
    interactionRows,
  );
  console.log(
    `Inserted ${interactionRows.length} interactions for ${sessions.length} sessions`,
  );

  await db.$executeRawUnsafe(`ANALYZE "Video"`);
  await db.$executeRawUnsafe(`ANALYZE "Interaction"`);

  const queries = [
    ...Object.values(TOPICS).flat(),
    ...Object.keys(TOPICS),
    "ラーメン",
    "旅行",
    "ギター",
    "how to cook noodles",
    "learn databases",
    "relaxing music",
    "zzqx nothing matches this",
  ];
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(path.join(OUT_DIR, "sessions.json"), JSON.stringify(sessions));
  writeFileSync(path.join(OUT_DIR, "queries.json"), JSON.stringify(queries));
  console.log(`Wrote ${OUT_DIR}/sessions.json and queries.json`);
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
