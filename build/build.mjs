// Inlina src/ en un sol HTML autònom: dist/guaitaCSVedit.html
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { fontFaceCSS, oflText } from './fonts.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

function jsFiles(dir) {
  const d = join(root, dir);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.js')).sort().map((f) => `/* ${dir}/${f} */\n` + read(`${dir}/${f}`));
}
const safeScript = (s) => s.replace(/<\/script/gi, '<\\/script');
const safeComment = (s) => s.replace(/--/g, '- -');

export function build() {
  const ofl = oflText();
  const header = read('src/header.txt').trim();
  const core = jsFiles('src/core').concat(jsFiles('src/worker'));
  const ui = ['i18n', 'logo'].map((n) => `/* src/ui/${n}.js */\n` + read(`src/ui/${n}.js`));
  const rest = jsFiles('src/ui').filter((s) => !/^\/\* src\/ui\/(i18n|logo)\.js \*\//.test(s));
  const oflJs = `var GCSV = globalThis.GCSV || (globalThis.GCSV = {});\nGCSV.OFL_TEXT = ${JSON.stringify(ofl)};`;
  const tpl = read('src/ui/index.html');
  const map = {
    HEADER: safeComment(header + '\n\n' + ofl),
    CSS: fontFaceCSS() + '\n' + read('src/ui/theme.css'),
    CORE: safeScript(core.join('\n')),
    WORKER_SRC: safeScript(core.filter((s) => /^\/\* src\/(core|worker)\//.test(s)).join('\n')),
    UI: safeScript([oflJs].concat(ui, rest).join('\n')),
  };
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in map)) throw new Error('Marcador desconegut: ' + k);
    return map[k];
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const html = build();
  mkdirSync(join(root, 'dist'), { recursive: true });
  writeFileSync(join(root, 'dist', 'guaitaCSVedit.html'), html);
  console.log(`dist/guaitaCSVedit.html: ${(html.length / 1024).toFixed(0)} KB`);
}
