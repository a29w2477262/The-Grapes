import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const dirsToCheck = ['server.js', 'src', 'public/assets/js', 'scripts', 'tests'];
const jsFiles = [];

function walk(rel) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return;
  const stat = fs.statSync(full);
  if (stat.isFile()) {
    if (full.endsWith('.js') || full.endsWith('.mjs')) jsFiles.push(full);
    return;
  }
  for (const entry of fs.readdirSync(full)) {
    walk(path.join(rel, entry));
  }
}

dirsToCheck.forEach(walk);

for (const file of jsFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

const requiredHtml = [
  'public/home/Home.html',
  'public/home-mobile/HomeMobile.html',
  'public/admin-dashboard/AdminDashboard.html',
  'public/admin-dashboard-mobile/AdminDashboardMobile.html',
  'public/student-dashboard/StudentDashboard.html',
  'public/agent-dashboard/AgentDashboard.html'
];
for (const rel of requiredHtml) {
  if (!fs.existsSync(path.join(root, rel))) {
    throw new Error(`Missing required portal page: ${rel}`);
  }
}

console.log(`Build verification passed: syntax checked ${jsFiles.length} JS/MJS files and verified ${requiredHtml.length} core portal HTML files.`);
