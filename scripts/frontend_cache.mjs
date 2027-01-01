import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const cacheFile = '.memor_frontend_cache';
const action = process.argv[2];

function fingerprint() {
  const input = process.env.MEMOR_FRONTEND_FINGERPRINT;
  if (!input || !existsSync('dist/index.html')) return null;

  const hash = createHash('sha256');
  hash.update(JSON.stringify([input, process.version, process.platform, process.arch,
    process.env.VITE_BASE_PATH, process.env.NODE_ENV, process.env.MEMOR_DESKTOP_BUILD]));
  if (existsSync('package-lock.json')) hash.update(readFileSync('package-lock.json'));

  for (const entry of readdirSync('dist', { recursive: true }).sort()) {
    const file = join('dist', entry);
    if (!statSync(file).isFile()) continue;
    hash.update(JSON.stringify(entry));
    hash.update(createHash('sha256').update(readFileSync(file)).digest());
  }
  return hash.digest('hex');
}

try {
  if (action === 'invalidate') {
    writeFileSync(cacheFile, '');
  } else if (action === 'save') {
    writeFileSync(cacheFile, fingerprint() ?? '');
  } else if (action === 'check') {
    const key = fingerprint();
    process.exitCode = key && key === readFileSync(cacheFile, 'utf8') ? 0 : 1;
  } else {
    process.exitCode = 1;
  }
} catch {
  process.exitCode = 1;
}
