import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DIST_DIR = path.resolve(__dirname, '..', 'dist');

const HOST = '127.0.0.1';
const PORT = Number(process.env.DBSTUDIO_WEB_PORT || '5173');
const DIST_DIR = path.resolve(process.env.DBSTUDIO_DIST_DIR || DEFAULT_DIST_DIR);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[DB Studio Web] Invalid DBSTUDIO_WEB_PORT: ${process.env.DBSTUDIO_WEB_PORT}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error(
    `[DB Studio Web] Không tìm thấy bản build tại "${DIST_DIR}". Hãy chạy "npm run build" trước.`,
  );
  process.exit(1);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function resolveStaticAsset(reqPath) {
  let cleanPath;
  try {
    cleanPath = decodeURIComponent(reqPath.split('?')[0] || '/');
  } catch {
    return null;
  }

  const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  const candidate = path.resolve(DIST_DIR, rel);
  if (candidate !== DIST_DIR && !candidate.startsWith(`${DIST_DIR}${path.sep}`)) {
    return null;
  }

  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }

  if (!path.extname(rel)) {
    return path.join(DIST_DIR, 'index.html');
  }

  return null;
}

const server = http.createServer((req, res) => {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const assetPath = resolveStaticAsset(req.url || '/');
  if (!assetPath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(assetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  let content = fs.readFileSync(assetPath);
  const dataPortOverride = process.env.DBSTUDIO_DATA_PORT?.trim();
  if (
    assetPath.endsWith(`${path.sep}index.html`) &&
    dataPortOverride &&
    /^\d+$/.test(dataPortOverride) &&
    dataPortOverride !== '3101'
  ) {
    const html = content.toString('utf8');
    const injected = html.replace(
      '</head>',
      `<script>window.__DBSTUDIO_DATA_SERVICE_URL__="http://127.0.0.1:${dataPortOverride}";</script></head>`,
    );
    content = Buffer.from(injected, 'utf8');
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(content.length),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  res.end(method === 'HEAD' ? undefined : content);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      `[DB Studio Web] Cổng ${PORT} đang bị chiếm. DB Studio không tự động đổi cổng để bảo toàn origin http://localhost:${PORT}. Hãy đóng tiến trình đang dùng cổng ${PORT} rồi thử lại.`,
    );
  } else {
    console.error('[DB Studio Web] Server error:', err?.message || err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[DB Studio Web] Ready at http://localhost:${PORT} (serving ${DIST_DIR})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  });
}
