import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'e2e', 'package.json'));
const pkgDir = path.dirname(require.resolve('playwright-core/package.json'));
const { version } = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));

const bundle = readFileSync(path.join(pkgDir, 'lib', 'coreBundle.js'), 'utf8').split('\n');
const marker = bundle.findIndex((line) => line.includes('generated/injectedScriptSource.ts"() {'));
const sourceLine = bundle.slice(marker, marker + 5).find((line) => /^\s*source\d* = ['"]/.test(line));
if (marker < 0 || !sourceLine) throw new Error(`Injected script not found in playwright-core@${version}; the bundle layout changed.`);

const literal = sourceLine.slice(sourceLine.indexOf('=') + 1).trim().replace(/;$/, '');
const source = new Function(`return ${literal};`)();
if (!source.includes('generateSelectorSimple') || !source.includes('module.exports')) {
  throw new Error(`Unexpected injected script shape in playwright-core@${version}.`);
}

const outDir = path.join(root, 'extension', 'vendor');
mkdirSync(outDir, { recursive: true });
writeFileSync(
  path.join(outDir, 'playwright-injected.js'),
  `// Generated from playwright-core@${version} (Apache-2.0) by scripts/vendor-playwright.mjs. Do not edit.
(() => {
  if (globalThis.__pwInjectedScriptClass) return;
  const module = {};
${source}
  globalThis.__pwInjectedScriptClass = module.exports.InjectedScript();
  globalThis.__pwInjectedScriptVersion = ${JSON.stringify(version)};
})();
`,
);
copyFileSync(path.join(pkgDir, 'LICENSE'), path.join(outDir, 'PLAYWRIGHT-LICENSE'));
copyFileSync(path.join(pkgDir, 'NOTICE'), path.join(outDir, 'PLAYWRIGHT-NOTICE'));
console.log(`Vendored Playwright injected script from playwright-core@${version} (${(source.length / 1024).toFixed(0)} KB)`);
