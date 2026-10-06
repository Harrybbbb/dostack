#!/usr/bin/env node
/**
 * Latency report (p50 / p95) from the run event log. Usage, from the repo root:
 *
 *   pnpm --filter @agentos/worker latency [--since 2026-10-04T00:00] [--until …] [--source VOICE|TYPED]
 *
 * Two views:
 * - Every run, from the timestamps its events already have (works for runs from before `run.latency`
 *   existed, so it gives the baseline): created → routed, → first action started / finished, → finished.
 * - Runs with a `run.latency` event (worker stage timings), grouped by route (fast / jev / openai), plus
 *   "since speech ended" for spoken requests that reported their timing.
 * Times are milliseconds. Reads DATABASE_URL (from the environment or the repo's .env). Prints no content.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const since = flag("since");
const until = flag("until");
const source = flag("source");

/** A line of the report (a CLI script: it prints, it doesn't log). */
const print = (line = "") => process.stdout.write(`${line}\n`);

const envFile = resolve(import.meta.dirname, "../../../.env");
if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
if (!process.env.DATABASE_URL) {
  process.stderr.write("DATABASE_URL isn't set.\n");
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

const where = [`r.status IN ('SUCCEEDED','FAILED','CANCELLED','TIMED_OUT','WAITING_FOR_APPROVAL')`];
const params = [];
if (since) where.push(`r."createdAt" >= $${params.push(since)}`);
if (until) where.push(`r."createdAt" < $${params.push(until)}`);
if (source) where.push(`r."inputSource" = $${params.push(source)}`);

const { rows } = await client.query(
  `SELECT r.id, r."inputSource" AS source, r."createdAt" AS created,
     (SELECT e.payload->>'via' FROM run_events e WHERE e."runId" = r.id AND e.type = 'run.routed' ORDER BY e.sequence LIMIT 1) AS via,
     (SELECT min(e."createdAt") FROM run_events e WHERE e."runId" = r.id AND e.type = 'run.routed') AS routed,
     (SELECT min(e."createdAt") FROM run_events e WHERE e."runId" = r.id AND e.type = 'tool.call') AS first_call,
     (SELECT min(e."createdAt") FROM run_events e WHERE e."runId" = r.id AND e.type = 'tool.result') AS first_result,
     (SELECT max(e."createdAt") FROM run_events e WHERE e."runId" = r.id AND e.type = 'run.status'
        AND e.payload->>'to' IN ('SUCCEEDED','FAILED','CANCELLED','TIMED_OUT')) AS finished,
     (SELECT e.payload FROM run_events e WHERE e."runId" = r.id AND e.type = 'run.latency' ORDER BY e.sequence LIMIT 1) AS latency,
     (SELECT e.payload->'timing' FROM run_events e WHERE e."runId" = r.id AND e.type = 'run.created' LIMIT 1) AS timing
   FROM runs r WHERE ${where.join(" AND ")} ORDER BY r."createdAt"`,
  params,
);
await client.end();

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (rank - low));
}

function table(title, metrics) {
  print();
  print(title);
  print(`${"metric".padEnd(44)}${"n".padStart(5)}${"p50".padStart(9)}${"p95".padStart(9)}`);
  for (const [name, values] of metrics) {
    const clean = values.filter((v) => Number.isFinite(v) && v >= 0);
    const cell = (v) => String(v ?? "–").padStart(9);
    print(
      `${name.padEnd(44)}${String(clean.length).padStart(5)}${cell(percentile(clean, 50))}${cell(percentile(clean, 95))}`,
    );
  }
}

const ms = (from, to) => (from && to ? new Date(to).getTime() - new Date(from).getTime() : NaN);
const groups = new Map();
for (const row of rows) {
  const key = `${row.source} · ${row.via ?? "unrouted"}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(row);
}

print(`Runs: ${rows.length}${since ? ` since ${since}` : ""}${until ? ` until ${until}` : ""}`);
for (const [key, list] of [...groups.entries()].sort()) {
  table(`From the event log — ${key}`, [
    ["created → routed", list.map((r) => ms(r.created, r.routed))],
    ["created → first action started", list.map((r) => ms(r.created, r.first_call))],
    ["created → first action finished", list.map((r) => ms(r.created, r.first_result))],
    ["created → finished", list.map((r) => ms(r.created, r.finished))],
  ]);
}

const timed = rows.filter((r) => r.latency && !r.latency.resumed);
const byRoute = new Map();
for (const row of timed) {
  const key = `${row.source} · ${row.latency.route ?? "unrouted"}`;
  if (!byRoute.has(key)) byRoute.set(key, []);
  byRoute.get(key).push(row);
}
for (const [key, list] of [...byRoute.entries()].sort()) {
  const stage = (name) => list.map((r) => r.latency.stages?.[name] ?? NaN);
  const spoken = list.filter((r) => r.timing);
  const sinceSpeech = (name) => spoken.map((r) => (r.latency.stages?.[name] ?? NaN) + r.timing.sinceSpeechEndMs);
  const sinceListening = (name) => spoken.map((r) => (r.latency.stages?.[name] ?? NaN) + r.timing.sinceListeningMs);
  table(`Worker stage timings (run.latency) — ${key}`, [
    ["created → picked up", stage("picked")],
    ["created → routed", stage("routed")],
    ["created → first model request", stage("firstModelRequest")],
    ["created → first tool call from the model", stage("firstToolCall")],
    ["created → first action validated", stage("firstActionValidated")],
    ["created → first action started", stage("firstActionStarted")],
    ["created → first action finished", stage("firstActionFinished")],
    ["created → stopped", stage("stopped")],
    ["model request (each)", list.flatMap((r) => r.latency.modelMs ?? [])],
    ["action (each)", list.flatMap((r) => r.latency.actionMs ?? [])],
    ["speech ended → request sent (client)", spoken.map((r) => r.timing.sinceSpeechEndMs)],
    ["speech ended → first action started", sinceSpeech("firstActionStarted")],
    ["speech ended → stopped", sinceSpeech("stopped")],
    ["listening started → first action started", sinceListening("firstActionStarted")],
  ]);
}
