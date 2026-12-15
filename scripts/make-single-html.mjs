// Packs the web export into ONE html file that opens with a double click (no server, no Node, no .bat).
// Fonts and other assets are embedded as data URIs so the file also works offline.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'dist-web';
const out = process.argv[3] ?? 'windows/GR-Yaris-Scope.html';
const jsDir = join(dir, '_expo/static/js/web');
const bundle = readdirSync(jsDir).find((f) => f.endsWith('.js'));
let js = readFileSync(join(jsDir, bundle), 'utf8');

const mime = { '.ttf': 'font/ttf', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
let embedded = 0;
js = js.replace(/\/assets\/[^"'`\\\s]+\.(ttf|png|svg|ico)/g, (url, ext) => {
  const file = join(dir, decodeURIComponent(url));
  if (!existsSync(file)) throw new Error(`Asset fehlt: ${url}`);
  embedded++;
  return `data:${mime['.' + ext]};base64,${readFileSync(file).toString('base64')}`;
});
if (/\/assets\/[^"'`]+\.(ttf|png)/.test(js)) throw new Error('Es sind noch Datei-Verweise übrig');
js = js.replace(/<\/script/gi, '<\\/script');

let html = readFileSync(join(dir, 'index.html'), 'utf8');
html = html.replace(/<script src="[^"]+" defer><\/script>/, () => `<script>${js}</script>`);
if (!html.includes(js.slice(0, 40))) throw new Error('Bundle konnte nicht eingebettet werden');
writeFileSync(out, html);
console.log(`${out}: ${(html.length / 1024).toFixed(0)} KB, ${embedded} Dateien eingebettet`);
