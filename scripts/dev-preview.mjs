import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distIndex = path.join(rootDir, 'dist', 'index.html');

function getLatestMtimeMs(targetPath) {
  let latest = 0;
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return stat.mtimeMs;
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      const m = getLatestMtimeMs(path.join(targetPath, entry.name));
      if (m > latest) latest = m;
    }
  }
  return latest;
}

function needsBuild() {
  if (!fs.existsSync(distIndex)) return true;
  const distMtime = fs.statSync(distIndex).mtimeMs;
  const srcLatest = Math.max(
    getLatestMtimeMs(path.join(rootDir, 'index.html')),
    getLatestMtimeMs(path.join(rootDir, 'vite.config.ts')),
    getLatestMtimeMs(path.join(rootDir, 'package.json')),
    getLatestMtimeMs(path.join(rootDir, 'src'))
  );
  return srcLatest > distMtime;
}

if (needsBuild()) {
  console.log('[dev-preview] Building fresh bundled assets to avoid proxy 429 rate limits...');
  const viteBin = path.join(rootDir, 'node_modules', '.bin', 'vite');
  const buildResult = spawnSync(viteBin, ['build', '--logLevel', 'warn'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (buildResult.status !== 0) {
    process.exit(buildResult.status ?? 1);
  }
}

const viteBin = path.join(rootDir, 'node_modules', '.bin', 'vite');
const child = spawn(viteBin, ['preview', '--port=3000', '--host=0.0.0.0', '--strictPort'], {
  cwd: rootDir,
  stdio: 'inherit',
});

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
