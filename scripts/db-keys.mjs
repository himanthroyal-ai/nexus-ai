// Creates the local Supabase JWT signing key (ES256, like hosted projects) if it doesn't exist.
// The file holds a private key: it is git-ignored and only ever used by the local stack and CI.
//   node scripts/db-keys.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const file = 'supabase/signing_keys.json';

const hasKey = () => {
  if (!existsSync(file)) return false;
  try {
    const keys = JSON.parse(readFileSync(file, 'utf8'));
    return (
      Array.isArray(keys) && keys.some((key) => key?.alg === 'ES256' && typeof key.d === 'string')
    );
  } catch {
    return false;
  }
};

if (hasKey()) {
  console.log(`${file}: ES256 signing key present`);
} else {
  // The CLI reads the file before appending, so start from an empty key list.
  writeFileSync(file, '[]');
  // One constant command string: pnpm is a shell shim on Windows.
  const result = spawnSync('pnpm exec supabase gen signing-key --algorithm ES256 --append', {
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: true,
  });
  if (result.status !== 0 || !hasKey()) {
    console.error(`Could not create ${file}`);
    process.exit(1);
  }
  console.log(`${file}: created an ES256 signing key`);
}
