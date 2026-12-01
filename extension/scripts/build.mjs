// Gera dist/ (Chrome/Edge, pronta para "Carregar sem compactação"), dist-firefox/ (Firefox) e
// dist-preview/ (pré-visualização do painel).

import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { zipFolder } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const distFx = join(root, 'dist-firefox');
const preview = join(root, 'dist-preview');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

if (!existsSync(join(root, 'icons', 'icon-128.png'))) execFileSync(process.execPath, [join(root, 'scripts', 'make-icons.mjs')], { stdio: 'inherit' });

const common = {
  bundle: true,
  format: 'iife',
  charset: 'utf8',
  legalComments: 'eof',
  logLevel: 'info',
  sourcemap: false,
  minify: false,
};

const entryPoints = {
  background: 'src/background/index.ts',
  content: 'src/content/index.ts',
  page: 'src/page/index.ts',
  'wa-config': 'src/page/wa-config.ts',
  grant: 'src/grant/index.ts',
};

// Scripts que rodam no contexto da própria página, nesta ordem (o wa-config vem antes do wa-js).
const PAGE_SCRIPTS = ['wa-config.js', 'vendor/wppconnect-wa.js', 'page.js'];

/**
 * Manifesto do Firefox a partir do do Chrome:
 * - background como script (o Firefox não roda service worker de extensão);
 * - id gecko (obrigatório no MV3 para storage e para assinar no addons.mozilla.org);
 * - scripts da página injetados pelo próprio navegador no "world": "MAIN" (Firefox 128+),
 *   em vez de <script src="moz-extension://..."> pelo content, que a CSP do WhatsApp pode barrar.
 */
function firefoxManifest(m) {
  const fx = structuredClone(m);
  fx.background = { scripts: ['background.js'] };
  fx.browser_specific_settings = {
    gecko: {
      id: 'waba-webe@extension',
      // 140: primeira versão que entende data_collection_permissions (sem alerta no AMO)
      strict_min_version: '140.0',
      data_collection_permissions: { required: ['none'] },
    },
    // no Android o data_collection_permissions só existe a partir da 142
    gecko_android: { strict_min_version: '142.0' },
  };
  const { matches } = fx.content_scripts[0];
  fx.content_scripts.push({ matches, js: PAGE_SCRIPTS, run_at: 'document_end', world: 'MAIN' });
  // sem <script src> injetado pelo content, a página não precisa acessar arquivos da extensão
  delete fx.web_accessible_resources;
  return fx;
}

/**
 * wa-js sem o único eval: `eval("require")("stream")` fica num trecho só para Node.js (leitura de
 * stream do pacote file-type) que nunca roda no navegador — lá ele já daria erro. Troca por uma
 * função que dá o mesmo erro, para o addons.mozilla.org não acusar "eval can be harmful".
 * O resto do arquivo segue idêntico ao do pacote npm.
 */
function patchedWaJs() {
  const src = readFileSync(join(root, 'node_modules', '@wppconnect', 'wa-js', 'dist', 'wppconnect-wa.js'), 'utf8');
  const needle = 'eval("require")';
  const count = src.split(needle).length - 1;
  if (count !== 1) throw new Error(`wa-js: esperava 1 eval("require"), achei ${count} — confira o patch em scripts/build.mjs`);
  const out = src.replace(needle, '(function(){throw new ReferenceError("require is not defined")})');
  if (/\beval\s*\(|new Function\s*\(/.test(out)) throw new Error('wa-js: ainda há eval/new Function depois do patch');
  return out;
}

/** Monta uma pasta de extensão completa e o .zip correspondente em release/. */
async function buildTarget({ out, firefox, zipName }) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'vendor'), { recursive: true });
  await build({
    ...common,
    target: firefox ? ['firefox140'] : ['chrome110'],
    define: { __FIREFOX__: String(firefox) },
    entryPoints,
    outdir: out,
    absWorkingDir: root,
  });

  // manifesto com a versão do package.json
  const manifest = JSON.parse(readFileSync(join(root, 'static', 'manifest.json'), 'utf8'));
  manifest.version = pkg.version;
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(firefox ? firefoxManifest(manifest) : manifest, null, 2));

  cpSync(join(root, 'static', 'grant.html'), join(out, 'grant.html'));
  cpSync(join(root, '_locales'), join(out, '_locales'), { recursive: true });
  cpSync(join(root, 'icons'), join(out, 'icons'), { recursive: true });
  writeFileSync(join(out, 'vendor', 'wppconnect-wa.js'), patchedWaJs());
  cpSync(join(root, 'node_modules', '@wppconnect', 'wa-js', 'dist', 'wppconnect-wa.js.LICENSE.txt'), join(out, 'vendor', 'wppconnect-wa.js.LICENSE.txt'));
  mkdirSync(join(out, 'licenses'), { recursive: true });
  cpSync(join(root, 'node_modules', '@wppconnect', 'wa-js', 'LICENSE'), join(out, 'licenses', 'wa-js-LICENSE.txt'));
  cpSync(join(root, 'node_modules', 'xlsx', 'LICENSE'), join(out, 'licenses', 'SheetJS-LICENSE.txt'));
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) if (existsSync(join(root, f))) cpSync(join(root, f), join(out, f));
  cpSync(join(root, 'static', firefox ? 'LEIA-ME-FIREFOX.txt' : 'LEIA-ME.txt'), join(out, 'LEIA-ME.txt'));

  // pacote .zip (Chrome Web Store / addons.mozilla.org, ou para guardar e enviar a alguém)
  mkdirSync(join(root, 'release'), { recursive: true });
  const zipPath = join(root, 'release', zipName);
  const nFiles = zipFolder(out, zipPath);
  return { zipPath, nFiles };
}

const chrome = await buildTarget({ out: dist, firefox: false, zipName: `waba-webe-chrome-${pkg.version}.zip` });
const firefox = await buildTarget({ out: distFx, firefox: true, zipName: `waba-webe-firefox-${pkg.version}.zip` });

rmSync(preview, { recursive: true, force: true });
mkdirSync(preview, { recursive: true });
await build({
  ...common,
  target: ['chrome110'],
  define: { __FIREFOX__: 'false' },
  entryPoints: { preview: 'src/preview/main.ts' },
  outdir: preview,
  absWorkingDir: root,
});
cpSync(join(root, 'static', 'preview.html'), join(preview, 'preview.html'));

// Na pasta do projeto do Craft Anything (que tem main.py), deixa cópias fáceis de achar:
// PARA-O-CHROME/ e PARA-O-FIREFOX/ (as pastas que se carregam no navegador) e os .zip ao lado.
const outer = join(root, '..');
const handy = [];
if (existsSync(join(outer, 'main.py'))) {
  for (const [name, src, zip] of [
    ['PARA-O-CHROME', dist, chrome.zipPath],
    ['PARA-O-FIREFOX', distFx, firefox.zipPath],
  ]) {
    const dest = join(outer, name);
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true });
    cpSync(zip, join(outer, basename(zip)));
    handy.push(dest);
  }
}

console.log(`\nOK: Chrome/Edge em ${dist}\n    zip em ${chrome.zipPath} (${chrome.nFiles} arquivos)`);
console.log(`    Firefox em ${distFx}\n    zip em ${firefox.zipPath} (${firefox.nFiles} arquivos)`);
for (const h of handy) console.log(`    pasta pronta: ${h}`);
console.log(`    pré-visualização em ${join(preview, 'preview.html')}`);
