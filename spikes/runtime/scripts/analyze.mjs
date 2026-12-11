// Summarises `wrangler tail --format json` output (pretty-printed JSON objects, one after
// another) into a Markdown table of CPU and wall time per scenario label.
//   node scripts/analyze.mjs [results/tail-….jsonl]   (defaults to the newest file)
import { readdirSync, readFileSync } from 'node:fs';

const file =
  process.argv[2] ??
  `results/${readdirSync('results')
    .filter((name) => name.startsWith('tail-'))
    .sort()
    .at(-1)}`;

function* events(text) {
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        yield JSON.parse(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
}

const percentile = (values, p) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const fmt = (value) =>
  value === null || value === undefined ? '—' : String(Math.round(value * 10) / 10);

const groups = new Map();
let missingCpu = 0;
for (const event of events(readFileSync(file, 'utf8'))) {
  const url = event.event?.request?.url;
  const label = url
    ? (new URL(url).searchParams.get('label') ?? new URL(url).pathname)
    : 'rpc/other';
  const where = event.entrypoint ?? event.scriptName ?? '?';
  const key = `${label} @ ${where}`;
  const group = groups.get(key) ?? { cpu: [], wall: [], outcomes: {} };
  if (typeof event.cpuTime === 'number') group.cpu.push(event.cpuTime);
  else missingCpu++;
  if (typeof event.wallTime === 'number') group.wall.push(event.wallTime);
  group.outcomes[event.outcome] = (group.outcomes[event.outcome] ?? 0) + 1;
  groups.set(key, group);
}

console.log(`Source: ${file}\n`);
console.log('| Scenario | n | Outcomes | CPU p50 (ms) | CPU p95 | CPU max | Wall p50 (ms) |');
console.log('|---|---|---|---|---|---|---|');
for (const [key, g] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
  const outcomes = Object.entries(g.outcomes)
    .map(([k, v]) => `${k}×${v}`)
    .join(', ');
  console.log(
    `| ${key} | ${g.cpu.length || Object.values(g.outcomes).reduce((a, b) => a + b, 0)} | ${outcomes} | ` +
      `${fmt(percentile(g.cpu, 50))} | ${fmt(percentile(g.cpu, 95))} | ${fmt(percentile(g.cpu, 100))} | ` +
      `${fmt(percentile(g.wall, 50))} |`,
  );
}
if (missingCpu > 0) {
  console.log(
    `\nNote: ${missingCpu} events had no cpuTime field; read those from the dashboard's Observability tab.`,
  );
}
