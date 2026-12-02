import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');

const isDevMode = process.argv.includes('--dev');
const DATA_PORT = Number(process.env.DBSTUDIO_DATA_PORT || '3101');
const WEB_PORT = Number(process.env.DBSTUDIO_WEB_PORT || '5173');

let dataChild = null;
let webChild = null;
let cleaningUp = false;

function cleanup(exitCode = 0) {
  if (cleaningUp) return;
  cleaningUp = true;
  for (const child of [webChild, dataChild]) {
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already exited
      }
    }
  }
  setTimeout(() => {
    for (const child of [webChild, dataChild]) {
      if (child && child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    }
    process.exit(exitCode);
  }, 1500);
}

async function waitForDataHealth(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (dataChild && dataChild.exitCode !== null) {
      throw new Error(`Local Data Service thoát sớm với mã ${dataChild.exitCode}.`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/data/v1/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Hết thời gian chờ Local Data Service khởi động.');
}

async function main() {
  if (!isDevMode && !fs.existsSync(path.join(APP_ROOT, 'dist', 'index.html'))) {
    console.error('[DB Studio] Chưa có dist/index.html. Hãy chạy "npm run build" trước.');
    process.exit(1);
  }

  console.log(`[DB Studio] 1/2 Starting Local Data Service on http://127.0.0.1:${DATA_PORT} ...`);
  dataChild = spawn(process.execPath, [path.join(APP_ROOT, 'server', 'src', 'index.ts')], {
    cwd: APP_ROOT,
    env: process.env,
    stdio: 'inherit',
  });

  dataChild.on('exit', (code) => {
    if (!cleaningUp && code !== 0) {
      console.error(`[DB Studio] Local Data Service exited unexpectedly (${code}).`);
      cleanup(code || 1);
    }
  });

  await waitForDataHealth(DATA_PORT);

  console.log(
    `[DB Studio] 2/2 Starting ${isDevMode ? 'Vite dev server' : 'local static app'} on http://localhost:${WEB_PORT} ...`,
  );

  if (isDevMode) {
    const viteBin = path.join(APP_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    webChild = spawn(
      process.execPath,
      [viteBin, '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'],
      {
        cwd: APP_ROOT,
        env: process.env,
        stdio: 'inherit',
      },
    );
  } else {
    webChild = spawn(process.execPath, [path.join(APP_ROOT, 'scripts', 'serve-web.mjs')], {
      cwd: APP_ROOT,
      env: { ...process.env, DBSTUDIO_WEB_PORT: String(WEB_PORT) },
      stdio: 'inherit',
    });
  }

  webChild.on('exit', (code) => {
    if (!cleaningUp) {
      cleanup(code || 0);
    }
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => cleanup(0));
}

main().catch((err) => {
  console.error('[DB Studio] Launch failed:', err instanceof Error ? err.message : String(err));
  cleanup(1);
});
