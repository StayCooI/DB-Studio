import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT =
  path.basename(__dirname) === 'app' || path.basename(__dirname) === 'scripts'
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname);

const DATA_HOST = '127.0.0.1';
const DATA_PORT = Number(process.env.DBSTUDIO_DATA_PORT || '3101');
const WEB_PORT = Number(process.env.DBSTUDIO_WEB_PORT || '5173');
const NO_OPEN = process.argv.includes('--no-open') || process.env.DBSTUDIO_NO_OPEN === '1';

const isPackagedMode = fs.existsSync(path.join(APP_ROOT, 'app', 'data-service.mjs'));
const DATA_ENTRY = isPackagedMode
  ? path.join(APP_ROOT, 'app', 'data-service.mjs')
  : path.join(APP_ROOT, 'server', 'src', 'index.ts');
const WEB_ENTRY = isPackagedMode
  ? path.join(APP_ROOT, 'app', 'serve-web.mjs')
  : path.join(APP_ROOT, 'scripts', 'serve-web.mjs');
const DIST_DIR = path.join(APP_ROOT, 'dist');

let dataChild = null;
let webChild = null;
let cleaningUp = false;

function isPortListening(host, port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function probeDbStudioDataService(port, timeoutMs = 1200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${DATA_HOST}:${port}/api/data/v1/health`, {
      signal: controller.signal,
    });
    if (!res.ok) return { isDbStudio: false, status: res.status };
    const body = await res.json();
    if (body && body.service === 'db-studio-local-data-service') {
      return { isDbStudio: true, body };
    }
    return { isDbStudio: false, status: res.status };
  } catch {
    return { isDbStudio: false };
  } finally {
    clearTimeout(timer);
  }
}

async function probeDbStudioWebServer(port, timeoutMs = 1200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${DATA_HOST}:${port}/`, {
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('DB Studio');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function stopOwnedChildren(exitCode = 0) {
  if (cleaningUp) return;
  cleaningUp = true;

  for (const child of [webChild, dataChild]) {
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already exited child
      }
    }
  }

  const timer = setTimeout(() => {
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
  timer.unref?.();

  // Exit promptly once both owned children have exited
  const checkDone = setInterval(() => {
    const webAlive = webChild && webChild.exitCode === null;
    const dataAlive = dataChild && dataChild.exitCode === null;
    if (!webAlive && !dataAlive) {
      clearInterval(checkDone);
      clearTimeout(timer);
      process.exit(exitCode);
    }
  }, 50);
  checkDone.unref?.();
}

async function waitForDataHealth(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (dataChild && dataChild.exitCode !== null) {
      throw new Error(`Dịch vụ lưu trữ dữ liệu (Local Data Service) đã thoát với mã ${dataChild.exitCode}.`);
    }
    const probe = await probeDbStudioDataService(port, 900);
    if (probe.isDbStudio) return probe.body;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Hết thời gian chờ Local Data Service khởi động.');
}

async function waitForWebReady(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (webChild && webChild.exitCode !== null) {
      throw new Error(`Máy chủ giao diện (Web Server) đã thoát với mã ${webChild.exitCode}.`);
    }
    try {
      const res = await fetch(`http://${DATA_HOST}:${port}/`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Hết thời gian chờ máy chủ giao diện web khởi động.');
}

function openDefaultBrowser(url) {
  try {
    let child;
    if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => {
      console.log(`[DB Studio] Không thể tự mở trình duyệt. Vui lòng tự truy cập: ${url}`);
    });
    child.unref();
  } catch {
    console.log(`[DB Studio] Không thể tự mở trình duyệt. Vui lòng tự truy cập: ${url}`);
  }
}

async function checkPreflightPorts() {
  const dataPortBusy = await isPortListening(DATA_HOST, DATA_PORT);
  if (dataPortBusy) {
    const dataProbe = await probeDbStudioDataService(DATA_PORT);
    if (dataProbe.isDbStudio) {
      const webIsDbStudio = await probeDbStudioWebServer(WEB_PORT);
      console.log('');
      console.log('[DB Studio] Phát hiện một phiên DB Studio khác đang chạy sẵn trên máy.');
      if (webIsDbStudio) {
        console.log(
          `[DB Studio] Bạn có thể tiếp tục học ngay bằng cách mở trình duyệt tại: http://localhost:${WEB_PORT}`,
        );
      } else {
        console.log(
          `[DB Studio] Local Data Service của DB Studio đang hoạt động tại 127.0.0.1:${DATA_PORT}.`,
        );
      }
      console.log(
        '[DB Studio] Để bảo toàn dữ liệu SQLite, hệ thống không khởi động hai dịch vụ lưu trữ cùng lúc và không tự đóng phiên cũ.',
      );
      console.log(
        '[DB Studio] Nếu bạn vừa tải phiên bản mới, hãy đóng cửa sổ DB Studio cũ trước rồi mở lại bản mới.',
      );
      return { alreadyRunningDbStudio: true };
    }

    console.error('');
    console.error(
      `[DB Studio] Lỗi: Cổng ${DATA_HOST}:${DATA_PORT} đang bị chiếm bởi một ứng dụng khác (không phải DB Studio).`,
    );
    console.error(
      `[DB Studio] DB Studio không tự động đổi cổng hoặc tắt tiến trình của ứng dụng khác.`,
    );
    console.error(
      `[DB Studio] Vui lòng đóng ứng dụng đang sử dụng cổng ${DATA_PORT} rồi khởi chạy lại DB Studio.`,
    );
    process.exit(1);
  }

  const webPortBusy = await isPortListening(DATA_HOST, WEB_PORT);
  if (webPortBusy) {
    const webIsDbStudio = await probeDbStudioWebServer(WEB_PORT);
    console.error('');
    if (webIsDbStudio) {
      console.error(
        `[DB Studio] Cổng ${WEB_PORT} đang được sử dụng bởi một giao diện DB Studio cũ (http://localhost:${WEB_PORT}).`,
      );
      console.error(
        '[DB Studio] Vui lòng đóng cửa sổ DB Studio cũ trước khi khởi chạy phiên bản mới.',
      );
    } else {
      console.error(
        `[DB Studio] Lỗi: Cổng ${WEB_PORT} đang bị chiếm bởi một ứng dụng khác (không phải DB Studio).`,
      );
      console.error(
        `[DB Studio] DB Studio giữ cố định origin http://localhost:${WEB_PORT} để bảo toàn dữ liệu trình duyệt và không tự động đổi cổng.`,
      );
      console.error(
        `[DB Studio] Vui lòng đóng ứng dụng đang sử dụng cổng ${WEB_PORT} rồi thử lại.`,
      );
    }
    process.exit(1);
  }

  return { alreadyRunningDbStudio: false };
}

async function main() {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    console.error(
      '[DB Studio] Lỗi bảo mật: Không chạy DB Studio bằng quyền root / administrator (sudo). Hãy chạy bằng tài khoản người dùng thông thường.',
    );
    process.exit(1);
  }

  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    console.error(
      `[DB Studio] Lỗi: Không tìm thấy bản giao diện tại "${DIST_DIR}". Vui lòng giải nén đầy đủ thư mục phát hành.`,
    );
    process.exit(1);
  }

  if (!fs.existsSync(DATA_ENTRY) || !fs.existsSync(WEB_ENTRY)) {
    console.error(
      '[DB Studio] Lỗi: Thiếu tệp thành phần ứng dụng trong thư mục "app/". Vui lòng giải nén lại từ tệp ZIP gốc.',
    );
    process.exit(1);
  }

  const preflight = await checkPreflightPorts();
  if (preflight.alreadyRunningDbStudio) {
    process.exit(0);
  }

  const childEnv = {
    ...process.env,
    DBSTUDIO_APP_ROOT: APP_ROOT,
    DBSTUDIO_DIST_DIR: DIST_DIR,
    DBSTUDIO_DATA_PORT: String(DATA_PORT),
    DBSTUDIO_WEB_PORT: String(WEB_PORT),
  };

  console.log('[DB Studio] DB Studio — GK2 Edition');
  console.log(`[DB Studio] 1/2 Đang khởi động Local Data Service (127.0.0.1:${DATA_PORT})...`);

  dataChild = spawn(process.execPath, [DATA_ENTRY], {
    cwd: APP_ROOT,
    env: childEnv,
    stdio: 'inherit',
  });

  dataChild.on('exit', async (code) => {
    if (cleaningUp) return;
    if (code !== 0) {
      const raceCheck = await probeDbStudioDataService(DATA_PORT, 600);
      if (raceCheck.isDbStudio) {
        console.error(
          `[DB Studio] Phát hiện một phiên DB Studio khác vừa khởi động đồng thời trên cổng ${DATA_PORT}. Phiên này sẽ dừng an toàn để tránh ghi đè dữ liệu.`,
        );
      } else {
        console.error(`[DB Studio] Local Data Service đã dừng bất ngờ (mã thoát ${code}).`);
      }
      stopOwnedChildren(code || 1);
    }
  });

  await waitForDataHealth(DATA_PORT);

  console.log(`[DB Studio] 2/2 Đang khởi động giao diện học tập (http://localhost:${WEB_PORT})...`);
  webChild = spawn(process.execPath, [WEB_ENTRY], {
    cwd: APP_ROOT,
    env: childEnv,
    stdio: 'inherit',
  });

  webChild.on('exit', (code) => {
    if (!cleaningUp) {
      stopOwnedChildren(code || 0);
    }
  });

  await waitForWebReady(WEB_PORT);

  const appUrl = `http://localhost:${WEB_PORT}`;
  console.log('');
  console.log(`[DB Studio] Sẵn sàng! Đang mở trình duyệt tại: ${appUrl}`);
  console.log('[DB Studio] Giữ cửa sổ này mở trong lúc học. Nhấn Ctrl+C hoặc đóng cửa sổ để dừng.');

  if (!NO_OPEN) {
    openDefaultBrowser(appUrl);
  }
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => stopOwnedChildren(0));
}

main().catch((err) => {
  console.error(
    '[DB Studio] Khởi động thất bại:',
    err instanceof Error ? err.message : String(err),
  );
  stopOwnedChildren(1);
});
