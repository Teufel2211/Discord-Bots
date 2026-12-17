const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const roots = ['bww/src', 'start-all.js', 'bot-sync.js'];
const files = [];

function walk(target) {
  if (!fs.existsSync(target)) return;
  const stat = fs.statSync(target);
  if (stat.isFile()) {
    if (target.endsWith('.js')) files.push(target);
    return;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(target, entry.name));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(path.join(target, entry.name));
  }
}

for (const item of roots) walk(path.join(root, item));
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed++;
    process.stderr.write('\nSyntaxfehler in ' + path.relative(root, file) + '\n' + (result.stderr || result.stdout));
  }
}
console.log('JavaScript-Syntax geprüft: ' + files.length + ' Dateien; Fehler: ' + failed + '.');
if (failed) process.exitCode = 1;
