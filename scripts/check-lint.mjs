import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const jsFiles = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'data' || entry === 'storage' || entry === '.git') continue;
    const full = path.join(dir, entry);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full);
    else if (entry.endsWith('.js') || entry.endsWith('.mjs')) jsFiles.push(full);
  }
}

walk(path.join(root, 'src'));
walk(path.join(root, 'public/assets/js'));
walk(path.join(root, 'scripts'));
walk(path.join(root, 'tests'));
if (fs.existsSync(path.join(root, 'server.js'))) jsFiles.push(path.join(root, 'server.js'));

for (const file of jsFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

// Check api-client contracts and duplicate IDs across public HTML
const apiClientPath = path.join(root, 'public/assets/js/api-client.js');
const apiClientSrc = fs.readFileSync(apiClientPath, 'utf8');
const exportedMethods = new Set();
const propRx = /^\s{4,}([A-Za-z0-9_]+)\s*(?::\s*async|\()/gm;
for (const m of apiClientSrc.matchAll(propRx)) {
  exportedMethods.add(m[1]);
}
for (const m of apiClientSrc.matchAll(/\b([A-Za-z0-9_]+)\s*:\s*\(/g)) {
  exportedMethods.add(m[1]);
}

const publicDir = path.join(root, 'public');
const missingMethods = [];
const duplicateIds = [];
const missingAssets = [];

function walkPublic(dir) {
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (entry === 'downloads') continue;
      walkPublic(full);
      continue;
    }
    if (!entry.endsWith('.html') && !entry.endsWith('.js')) continue;
    const text = fs.readFileSync(full, 'utf8');
    const rel = path.relative(root, full);

    for (const m of text.matchAll(/\bwindow\.TGIApi\.([A-Za-z0-9_]+)\s*\(/g)) {
      if (!exportedMethods.has(m[1]) && !apiClientSrc.includes(`${m[1]}(`) && !apiClientSrc.includes(`${m[1]}:`)) {
        missingMethods.push(`${rel} -> TGIApi.${m[1]}`);
      }
    }

    if (entry.endsWith('.html')) {
      const seenIds = new Set();
      for (const m of text.matchAll(/(?<![A-Za-z0-9_-])id=["']([^"']+)["']/g)) {
        const idVal = m[1];
        if (seenIds.has(idVal)) duplicateIds.push(`${rel} -> #${idVal}`);
        seenIds.add(idVal);
      }
      for (const m of text.matchAll(/<script[^>]+src=["'](\/assets\/js\/[^"'?]+)(?:\?[^"']*)?["']/gi)) {
        const assetRel = m[1].replace(/^\/+/, '');
        if (!fs.existsSync(path.join(publicDir, assetRel))) {
          missingAssets.push(`${rel} -> ${m[1]}`);
        }
      }
    }
  }
}
walkPublic(publicDir);

if (missingMethods.length || duplicateIds.length || missingAssets.length) {
  console.error('Lint check issues found:');
  if (missingMethods.length) console.error('Missing TGIApi methods:', missingMethods);
  if (duplicateIds.length) console.error('Duplicate HTML IDs:', duplicateIds);
  if (missingAssets.length) console.error('Missing JS assets:', missingAssets);
  process.exit(1);
}

console.log(`Lint verification passed: ${jsFiles.length} JS/MJS files checked, 0 missing TGIApi methods, 0 duplicate HTML IDs, 0 missing JS assets.`);
