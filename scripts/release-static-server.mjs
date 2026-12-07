import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBundledDocsHandler } from './bundled-docs-server.mjs';
import {
  resolvePersonalDocsDir,
  resolveProgressDir,
  resolveUserDataHome,
} from './user-data-paths.mjs';
import { createLocalProgressHandler, PROFILE_META_FILENAME } from './user-progress-store.mjs';
import { createLocalPersonalDocsHandler } from './user-personal-docs-store.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.join(appRoot, 'web');
const handleBundledDocs = createBundledDocsHandler(path.join(appRoot, 'bundled-docs'));

function readBuildMeta() {
  try {
    const raw = fs.readFileSync(path.join(appRoot, 'build-meta.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
function readProfileMetaSafe(progressDir) {
  try {
    const raw = fs.readFileSync(path.join(progressDir, PROFILE_META_FILENAME), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const buildMeta = readBuildMeta();
const userDataHome = resolveUserDataHome({ env: process.env });
const progressDir =
  process.env.DBSTUDIO_PROGRESS_DIR ||
  resolveProgressDir(userDataHome);
const personalDocsDir =
  process.env.DBSTUDIO_PERSONAL_DOCS_DIR ||
  resolvePersonalDocsDir(userDataHome);
const writerMeta = {
  appVersion: buildMeta?.version ?? '1.0.0',
  contentVersion: buildMeta?.contentVersion ?? 'real-exam-mastery-278',
  storageSchemaVersion: 8,
  backupSchemaVersion: 2,
  buildSha: buildMeta?.buildSha ?? process.env.DBSTUDIO_BUILD_SHA ?? 'dev-local',
};
const handleLocalProgress = process.env.DBSTUDIO_INSTANCE_TOKEN
  ? createLocalProgressHandler({
      progressDir,
      instanceToken: process.env.DBSTUDIO_INSTANCE_TOKEN,
      writerMeta,
    })
  : null;
const handleLocalPersonalDocs = process.env.DBSTUDIO_INSTANCE_TOKEN
  ? createLocalPersonalDocsHandler({
      personalDocsDir,
      instanceToken: process.env.DBSTUDIO_INSTANCE_TOKEN,
    })
  : null;
if (!fs.statSync(path.join(root, 'index.html'), { throwIfNoEntry: false })?.isFile()) {
  throw new Error('Thiếu web/index.html trong gói DB Studio.');
}
const port = Number(process.env.WEB_PORT || 4273);
const mime = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const server = http.createServer((request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
  } catch {
    response.writeHead(400).end('Bad request');
    return;
  }
  if (handleLocalProgress?.(request, response, pathname)) {
    return;
  }
  if (handleLocalPersonalDocs?.(request, response, pathname)) {
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (pathname === '/__dbstudio_runtime.json') {
    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') {
      response.end();
    } else {
      const profileMeta = readProfileMetaSafe(progressDir);
      response.end(JSON.stringify({
        app: 'db-studio',
        version: buildMeta?.version ?? '1.0.0',
        buildSha: buildMeta?.buildSha ?? process.env.DBSTUDIO_BUILD_SHA ?? 'dev-local',
        candidateId: buildMeta?.candidateId ?? process.env.DBSTUDIO_CANDIDATE_ID ?? 'local-dev',
        target: buildMeta?.target ?? `${process.platform}-${process.arch}`,
        contentVersion: buildMeta?.contentVersion ?? 'real-exam-mastery-278',
        storageSchemaVersion: 8,
        backupSchemaVersion: 2,
        instanceToken: process.env.DBSTUDIO_INSTANCE_TOKEN ?? null,
        webPort: port,
        runnerUrl: process.env.DBSTUDIO_RUNNER_URL ?? 'http://127.0.0.1:3173',
        dbPort: Number(process.env.DB_PORT || 0),
        localProgressSync: Boolean(handleLocalProgress),
        personalDocsSync: Boolean(handleLocalPersonalDocs),
        previewMode: process.env.DBSTUDIO_PREVIEW === '1',
        profileId: profileMeta?.profileId ?? null,
        runtime: {
          nodeVersion: process.versions.node,
          nodeSource: process.env.DBSTUDIO_NODE_SOURCE ?? 'system',
          mysqlVersion: process.env.DBSTUDIO_MYSQL_VERSION ?? null,
          mysqlSource: process.env.DBSTUDIO_MYSQL_SOURCE ?? 'system',
          runtimeDir: process.env.DBSTUDIO_RUNTIME_DIR ?? null,
          offlineReady: true,
        },
      }));
    }
    return;
  }
  if (handleBundledDocs(request, response)) {
    return;
  }
  const candidate = path.resolve(root, `.${pathname}`);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    response.writeHead(404).end('Not found');
    return;
  }
  const isFile = fs.existsSync(candidate) && fs.statSync(candidate).isFile();
  if (!isFile && pathname !== '/' && !pathname.startsWith('/assets/')) {
    response.writeHead(302, { Location: '/#/', 'Cache-Control': 'no-store' }).end();
    return;
  }
  const target = isFile ? candidate : path.join(root, 'index.html');
  if (!fs.existsSync(target)) {
    response.writeHead(503).end('Production frontend is missing. Rebuild the release package.');
    return;
  }
  response.writeHead(200, {
    'Cache-Control': path.basename(target) === 'index.html' ? 'no-store' : 'no-cache',
    'Content-Type': mime[path.extname(target)] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') response.end();
  else fs.createReadStream(target).pipe(response);
});

process.on('disconnect', () => {
  server.close();
  server.closeAllConnections();
});

server.listen(port, '127.0.0.1', () => {
  process.send?.('ready');
  console.log(`[DB Studio] Production frontend at http://127.0.0.1:${port}`);
});
