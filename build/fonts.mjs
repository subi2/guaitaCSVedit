// Llegeix els WOFF2 (subconjunts Latin1 i Latin2) de node_modules i genera @font-face en base64.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RANGES = {
  Latin1: 'U+0020-007E, U+00A0-00FF, U+0131, U+0152-0153, U+02C6, U+02DA, U+02DC, U+2013-2014, U+2018-201A, U+201C-201E, U+2020-2022, U+2026, U+2030, U+2039-203A, U+2044, U+20AC, U+2122, U+2212, U+FB01-FB02',
  Latin2: 'U+0100-0101, U+0104-0130, U+0132-0151, U+0154-017F, U+018F, U+0192, U+01A0-01A1, U+01AF-01B0, U+01FA-01FF, U+0218-021B, U+0237, U+0259, U+1E80-1E85, U+1E9E, U+20A1, U+20A4, U+20A6, U+20A8-20AA, U+20AD-20AE, U+20B1-20B2, U+20B4-20B5, U+20B8-20BA, U+20BD, U+20BF',
};
const FAMILIES = [
  { family: 'IBM Plex Sans', pkg: 'plex-sans', prefix: 'IBMPlexSans', weights: [[400, 'Regular'], [500, 'Medium'], [600, 'SemiBold']] },
  { family: 'IBM Plex Mono', pkg: 'plex-mono', prefix: 'IBMPlexMono', weights: [[400, 'Regular'], [500, 'Medium']] },
];

export function fontFaceCSS() {
  const out = [];
  for (const f of FAMILIES) {
    for (const [weight, name] of f.weights) {
      for (const [subset, range] of Object.entries(RANGES)) {
        const file = join(root, 'node_modules', '@ibm', f.pkg, 'fonts', 'split', 'woff2', `${f.prefix}-${name}-${subset}.woff2`);
        const b64 = readFileSync(file).toString('base64');
        out.push(`@font-face{font-family:'${f.family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:${range}}`);
      }
    }
  }
  return out.join('\n');
}

export function oflText() {
  const txt = readFileSync(join(root, 'node_modules', '@ibm', 'plex-sans', 'LICENSE.txt'), 'utf8').replace(/\r\n/g, '\n');
  return txt.trim();
}
