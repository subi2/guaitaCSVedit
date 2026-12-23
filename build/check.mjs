// Extreu tots els <script> del dist i passa node --check a cadascun.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'dist', 'guaitaCSVedit.html'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'gcsv-check-'));
let n = 0;
for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
  const f = join(dir, `script${n++}.js`);
  writeFileSync(f, m[1]);
  execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
}
console.log(`check: ${n} scripts OK`);
