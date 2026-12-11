// Drives the deployed spike Worker and records per-invocation CPU time via `wrangler tail`.
//
//   node scripts/drive.mjs https://nexus-spike.<your-subdomain>.workers.dev
//   node scripts/drive.mjs http://localhost:8787 --local     (smoke test, no tail)
//
// Every request carries `label=<scenario>` so scripts/analyze.mjs can group tail events.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { burn } from './burn-local.mjs';

const base = process.argv[2]?.replace(/\/$/, '');
const local = process.argv.includes('--local');
const option = (name) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
// --only=stream,embed runs just the scenarios whose label starts with one of these.
const only = option('only')?.split(',').filter(Boolean) ?? [];
// --gap=1000 waits that long between requests. Live tail samples bursty traffic, so a slower
// pace captures more of the invocations.
const gapMs = Number(option('gap') ?? 150);
if (!base) {
  console.error('usage: node scripts/drive.mjs <spike base URL> [--local] [--only=a,b] [--gap=ms]');
  process.exit(1);
}

// Calibrate the busy loop on this machine; Cloudflare's CPUs differ, which is why the real
// numbers come from tail's cpuTime, not from these labels.
function iterationsPerMs() {
  burn(5_000_000);
  const start = performance.now();
  burn(50_000_000);
  return 50_000_000 / (performance.now() - start);
}
const perMs = iterationsPerMs();
console.log(`calibration: ~${Math.round(perMs).toLocaleString()} iterations per ms (local)`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync('results', { recursive: true });

let tail;
/** Stops `wrangler tail` and its child processes (on Windows, kill() would leave them running). */
function stopTail() {
  if (!tail || tail.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(tail.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    tail.kill();
  }
}
process.on('exit', stopTail); // also on crashes, so no tail session is left running

if (!local) {
  const tailFile = `results/tail-${stamp}.jsonl`;
  // A fixed command string: npx is a .cmd file on Windows and needs the shell there.
  const tailCommand = 'npx --no-install wrangler tail nexus-spike --format json';
  const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true' };
  tail =
    process.platform === 'win32'
      ? spawn(tailCommand, { shell: true, env })
      : spawn('npx', tailCommand.split(' ').slice(1), { env });
  tail.stdout.pipe(createWriteStream(tailFile));
  tail.stderr.on('data', (data) => process.stderr.write(data));

  // Don't trust a log line: probe until a request actually shows up in the tail output.
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (tail.exitCode !== null) throw new Error(`wrangler tail exited (${tail.exitCode})`);
    if (Date.now() > deadline) {
      stopTail();
      throw new Error('wrangler tail delivered no events within 90 s');
    }
    await fetch(`${base}/baseline?label=tail-probe`).catch(() => undefined);
    await sleep(3_000);
    if (readFileSync(tailFile, 'utf8').includes('tail-probe')) break;
  }
  console.log(`tail connected → ${tailFile}`);
}

const results = [];
async function hit(label, path, init = {}) {
  if (only.length > 0 && !only.some((prefix) => label.startsWith(prefix))) return;
  const url = `${base}${path}${path.includes('?') ? '&' : '?'}label=${encodeURIComponent(label)}`;
  const started = performance.now();
  let status = 0;
  let body = '';
  try {
    const response = await fetch(url, init);
    status = response.status;
    body = await response.text(); // read to the end so streams finish
  } catch (error) {
    body = String(error);
  }
  const ms = Math.round(performance.now() - started);
  results.push({ label, status, ms, bytes: body.length, sample: body.slice(0, 160) });
  console.log(
    `${label.padEnd(22)} ${String(status).padStart(3)} ${String(ms).padStart(6)} ms  ${body.slice(0, 80).replace(/\s+/g, ' ')}`,
  );
  await sleep(gapMs);
}
const times = async (n, fn) => {
  for (let i = 0; i < n; i++) await fn(i);
};

// Fresh ES256 key pair per run; the Worker caches the imported public key per isolate.
const { privateKey, publicKey } = await generateKeyPair('ES256');
const jwkHeader = encodeURIComponent(JSON.stringify(await exportJWK(publicKey)));
const token = await new SignJWT({ sub: 'spike-user', role: 'authenticated' })
  .setProtectedHeader({ alg: 'ES256' })
  .setIssuer('nexus-spike')
  .setAudience('nexus')
  .setIssuedAt()
  .setExpirationTime('1h')
  .sign(privateKey);
const auth = { headers: { authorization: `Bearer ${token}`, 'x-spike-jwk': jwkHeader } };

await times(10, () => hit('baseline', '/baseline'));
for (const ms of [1, 2, 5, 8, 12, 20, 50]) {
  await times(3, () => hit(`burn-${ms}ms`, `/burn?iters=${Math.round(ms * perMs)}`));
}
// Worst case: one event per network chunk, one write per token.
await times(5, () => hit('stream-1k', '/stream?tokens=1000'));
await times(5, () => hit('stream-4k', '/stream?tokens=4000'));
// Same, but one write per read; then several events per network chunk, as real streams often
// arrive. Shows whether CPU follows tokens or chunks.
await times(5, () => hit('stream-1k-coalesce', '/stream?tokens=1000&coalesce=1'));
await times(5, () => hit('stream-1k-per5', '/stream?tokens=1000&per=5&coalesce=1'));
await times(5, () => hit('stream-1k-per20', '/stream?tokens=1000&per=20&coalesce=1'));
await times(5, () => hit('stream-4k-per5', '/stream?tokens=4000&per=5&coalesce=1'));
// Candidate design: the Durable Object does the stream work; the Worker only relays it.
await times(5, () => hit('do-stream-1k', '/do/stream?tokens=1000'));
await times(5, () => hit('do-stream-4k', '/do/stream?tokens=4000'));
await times(5, () => hit('do-stream-4k-per5', '/do/stream?tokens=4000&per=5&coalesce=1'));
await times(10, () => hit('jwt-1', '/jwt?n=1', auth));
await times(3, () => hit('jwt-10', '/jwt?n=10', auth));
await times(10, () => hit('do-ping', '/do/ping'));
for (const ms of [5, 20, 100, 500, 2000]) {
  await times(2, () => hit(`do-burn-${ms}ms`, `/do/burn?iters=${Math.round(ms * perMs)}`));
}
if (!local) {
  await times(8, () => hit('ratelimit', '/ratelimit'));
  for (const batch of [1, 8, 32, 64])
    await times(2, () => hit(`embed-${batch}`, `/embed?batch=${batch}`));
}

writeFileSync(`results/drive-${stamp}.json`, JSON.stringify({ base, perMs, results }, null, 2));
if (tail) {
  console.log('waiting 20 s for the last tail events…');
  await sleep(20_000);
  stopTail();
}
console.log(`done → results/drive-${stamp}.json${tail ? ' (then run: pnpm analyze)' : ''}`);
process.exit(0);
