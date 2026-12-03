// Native release smoke test: extracts the real ZIP into a Vietnamese+space path, runs the launcher
// with a stripped PATH (no node/npm) and an isolated data dir (never touches real user data).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1] ?? d;
const zipDir = path.resolve(arg('zip-dir', path.join(os.homedir(), 'Desktop', 'DB-Studio-v0.1.0-Release')));
const target = arg('target', 'macos-arm64');
const DATA_PORT = Number(arg('data-port', '3201'));
const WEB_PORT = Number(arg('web-port', '4173'));
const results = [];
const check = (id, ok, detail = '') => {
  results.push({ id, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isWin = target.startsWith('windows');
const launcherName = isWin ? 'Start-DB-Studio.bat' : target.startsWith('macos') ? 'Start-DB-Studio.command' : 'Start-DB-Studio.sh';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'db studio kiểm thử '));
const dataDir = path.join(root, 'DBStudioData');
const strippedPath = isWin ? process.env.PATH : '/usr/bin:/bin';
const updateMock = http.createServer((_req, res) => {
  const port = updateMock.address()?.port;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify([
      {
        tag_name: 'v0.2.0',
        name: 'DB Studio v0.2.0 (smoke fixture)',
        html_url: `http://127.0.0.1:${port}/releases/v0.2.0`,
        draft: false,
        prerelease: false,
        assets: [
          'windows-x64',
          'macos-arm64',
          'macos-x64',
          'linux-x64',
        ].map((platform) => ({
          name: `DB-Studio-v0.2.0-${platform}.zip`,
          browser_download_url: `http://127.0.0.1:${port}/assets/DB-Studio-v0.2.0-${platform}.zip`,
          size: 1234,
        })),
      },
    ]),
  );
});
await new Promise((resolve) => updateMock.listen(0, '127.0.0.1', resolve));
const updateApiUrl = `http://127.0.0.1:${updateMock.address().port}/releases`;

function extract(name) {
  const dest = path.join(root, name);
  fs.mkdirSync(dest, { recursive: true });
  const zip = path.join(zipDir, `DB-Studio-v0.1.0-${target}.zip`);
  if (isWin) execFileSync('tar', ['-xf', zip, '-C', dest]);
  else execFileSync('unzip', ['-q', zip, '-d', dest]);
  return path.join(dest, `DB-Studio-v0.1.0-${target}`);
}

function launch(dir, extraEnv = {}) {
  const env = {
    PATH: strippedPath,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    SystemRoot: process.env.SystemRoot,
    DBSTUDIO_NO_OPEN: '1',
    DBSTUDIO_DATA_DIR: dataDir,
    DBSTUDIO_DATA_PORT: String(DATA_PORT),
    DBSTUDIO_WEB_PORT: String(WEB_PORT),
    DBSTUDIO_UPDATE_API_URL: updateApiUrl,
    ...extraEnv,
  };
  const cmd = isWin ? 'cmd' : '/bin/sh';
  const args = isWin ? ['/c', path.join(dir, launcherName)] : [path.join(dir, launcherName)];
  const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWin });
  child.out = '';
  child.stdout.on('data', (c) => (child.out += c));
  child.stderr.on('data', (c) => (child.out += c));
  child.exited = new Promise((res) => child.on('exit', (code) => res(code)));
  return child;
}

async function waitUp(timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${WEB_PORT}/`);
      const h = await fetch(`http://127.0.0.1:${DATA_PORT}/api/data/v1/health`);
      if (r.ok && h.ok) return true;
    } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}

const origin = `http://localhost:${WEB_PORT}`;
async function api(p, method = 'GET', body, token) {
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  if (token) headers['X-DBStudio-Session'] = token;
  const r = await fetch(`http://127.0.0.1:${DATA_PORT}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
async function session() {
  const r = await fetch(`http://127.0.0.1:${DATA_PORT}/api/data/v1/session`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-DBStudio-Client': 'db-studio-web' },
    body: '{}',
  });
  return (await r.json()).sessionToken;
}
const draft = (v) => ({ questionId: 'ch4-khang-p4-q1', answerInput: v, scratchpad: '', selfCheckedRubricIds: [], revealedHintLevel: 0, collapsedHints: { 1: false, 2: false, 3: false }, bookmarked: false, updatedAt: Date.now() });

async function stop(child) {
  if (!child) return;
  try { isWin ? child.kill() : process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
  await Promise.race([child.exited, sleep(5000)]);
}
const portFree = async (p) => { try { await fetch(`http://127.0.0.1:${p}/`); return false; } catch { return true; } };

try {
  // A/B/C: new folder, stripped PATH, Vietnamese+space path
  const dirA = extract('Thư mục A (bản đầu)');
  const l1 = launch(dirA);
  const up = await waitUp();
  check('A-C start from fresh folder w/ spaces+Vietnamese, PATH stripped (no node/npm)', up, dirA);
  for (let i = 0; i < 20 && !/Sẵn sàng/.test(l1.out); i++) await sleep(150);
  check('launcher printed ready message', /Sẵn sàng/.test(l1.out));
  const html = await (await fetch(`http://127.0.0.1:${WEB_PORT}/`)).text();
  check('N SQL Lab not in nav / profile: bundle has GK2 edition title', html.includes('GK2 Edition'));
  const bundles = fs.readdirSync(path.join(dirA, 'dist', 'assets')).filter((f) => f.endsWith('.js'));
  const js = bundles.map((f) => fs.readFileSync(path.join(dirA, 'dist', 'assets', f), 'utf8')).join('\n');
  check('N sqlLabEnabled=false in release bundle', /sqlLabEnabled:\s*!1|sqlLabEnabled:\s*false/.test(js));
  const extUrls = [...new Set(js.match(/https?:\/\/[^"'`\s)]+/g) ?? [])].filter((u) => !/localhost|127\.0\.0\.1|w3\.org|reactjs|react\.dev|github\.com|api\.github\.com|katex|mozilla|developer|fb\.me|legacy\.reactjs/.test(u));
  check('P no cloud-service URLs in bundle (supabase/firebase/cloudflare)', !/supabase|firebase|cloudflare|wrangler/i.test(js), extUrls.slice(0, 5).join(' | '));

  // E: create progress
  const tok = await session();
  const w = await api('/api/data/v1/drafts/theory/ch4-khang-p4-q1', 'PUT', { item: draft('TIEN_DO_A'), expectedRevision: 0 }, tok);
  check('E write progress', w.status === 200);
  const dd = (await api('/api/data/v1/bootstrap', 'GET', null, tok)).json;
  check('Q data dir isolated (not real DBStudio dir)', dd.dataDir === dataDir && !dd.dataDir.includes('Application Support'), dd.dataDir);
  check('runtime platform/arch reported', Boolean(dd.runtimePlatform && dd.runtimeArch), `${dd.runtimePlatform}/${dd.runtimeArch}`);

  // J: second launcher concurrently/while running -> no 2nd data service, no failure of first
  const l2 = launch(dirA);
  const code2 = await Promise.race([l2.exited, sleep(15000).then(() => 'timeout')]);
  check('J second launcher detects running instance, exits cleanly 0 (no second service)', code2 === 0 && /đang chạy sẵn/.test(l2.out), `code=${code2}`);
  check('J first instance still healthy', await waitUp(3000));

  // clean stop: kills children, frees ports
  await stop(l1);
  await sleep(500);
  check('clean stop frees ports (no orphan children)', (await portFree(DATA_PORT)) && (await portFree(WEB_PORT)));
  check('lock released after clean stop', !fs.existsSync(path.join(dataDir, 'service.lock.json')));

  // F: upgrade -> new folder B, delete folder A, progress kept
  const dirB = extract('Thư mục B (bản mới)');
  fs.rmSync(path.join(root, 'Thư mục A (bản đầu)'), { recursive: true, force: true });
  const l3 = launch(dirB);
  check('F start new folder after deleting old', await waitUp());
  const tok3 = await session();
  const b3 = (await api('/api/data/v1/bootstrap', 'GET', null, tok3)).json;
  check('E/F/G progress retained across restart + new folder + old folder deleted', b3.data.theoryDrafts['ch4-khang-p4-q1']?.answerInput === 'TIEN_DO_A');

  // H: backup export / import (merge + replace) from release
  const ex = await api('/api/data/v1/backup/export', 'POST', {}, tok3);
  check('H backup export', ex.status === 200 && ex.json.envelope.recordSummary.theoryDraftsCount === 1);
  const rep = await api('/api/data/v1/backup/import', 'POST', { envelope: ex.json.envelope, mode: 'replace', confirmReplace: true, importToken: 'smoke-tok', expectedDatasetEpoch: b3.datasetEpoch }, tok3);
  const rep2 = await api('/api/data/v1/backup/import', 'POST', { envelope: ex.json.envelope, mode: 'replace', confirmReplace: true, importToken: 'smoke-tok' }, tok3);
  check('H/8B replace import + idempotent retry (alreadyCommitted)', rep.status === 200 && rep2.json?.alreadyCommitted === true);

  // L/M: update checker endpoints against a local fixture (no external network)
  const up1 = await api('/api/data/v1/updates/check', 'GET', null, tok3);
  check(
    'L update check selects newer platform asset from local fixture',
    up1.json?.status === 'update_available' &&
      up1.json?.latestVersion === '0.2.0' &&
      up1.json?.assetName === `DB-Studio-v0.2.0-${target}.zip`,
    `${up1.json?.status}:${up1.json?.assetName}`,
  );

  // K: SIGKILL data service child -> launcher exits; restart recovers stale lock
  try {
    const pids = execFileSync('pgrep', ['-f', 'app/data-service.mjs']).toString().trim().split('\n');
    for (const pid of pids) process.kill(Number(pid), 'SIGKILL');
  } catch { /* none */ }
  const code3 = await Promise.race([l3.exited, sleep(10000).then(() => 'timeout')]);
  await stop(l3);
  check('K data service SIGKILL -> launcher stops web child, ports freed', code3 !== 'timeout' && (await portFree(WEB_PORT)), `code=${code3}`);
  check('K stale lock left after SIGKILL', fs.existsSync(path.join(dataDir, 'service.lock.json')));
  const l4 = launch(dirB);
  check('K restart recovers stale lock and serves with data intact', await waitUp());
  const tok4 = await session();
  const b4 = (await api('/api/data/v1/bootstrap', 'GET', null, tok4)).json;
  check('K data intact after crash', b4.data.theoryDrafts['ch4-khang-p4-q1']?.answerInput === 'TIEN_DO_A');
  await stop(l4);

  // I: port occupied by other app (data port + web port)
  const other = http.createServer((_q, r) => r.end('x'));
  await new Promise((r) => other.listen(DATA_PORT, '127.0.0.1', r));
  const l5 = launch(dirB);
  const c5 = await Promise.race([l5.exited, sleep(10000).then(() => 'timeout')]);
  check('I data port busy by other app: refuses, clear message, does not kill', c5 === 1 && /ứng dụng khác/.test(l5.out) && (await fetch(`http://127.0.0.1:${DATA_PORT}/`).then((r) => r.text()) === 'x'), `code=${c5}`);
  await new Promise((r) => other.close(r));
  const other2 = http.createServer((_q, r) => r.end('x'));
  await new Promise((r) => other2.listen(WEB_PORT, '127.0.0.1', r));
  const l6 = launch(dirB);
  const c6 = await Promise.race([l6.exited, sleep(10000).then(() => 'timeout')]);
  check('I web port busy by other app: refuses, no data service left running', c6 === 1 && (await portFree(DATA_PORT)), `code=${c6}`);
  await new Promise((r) => other2.close(r));

  // J2: two launchers started simultaneously
  const lA = launch(dirB);
  const lB = launch(dirB);
  await Promise.race([Promise.all([lA.exited, lB.exited]), sleep(20000)]);
  const alive = [lA, lB].filter((l) => l.exitCode === null).length;
  const procCount = (() => { try { return execFileSync('pgrep', ['-f', 'app/data-service.mjs']).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } })();
  check('J simultaneous launchers: exactly one data service, DB healthy', procCount === 1 && (await waitUp(5000)), `alive=${alive} dataSvc=${procCount}`);
  await stop(lA); await stop(lB);
  try { execFileSync('pkill', ['-f', 'app/data-service.mjs']); } catch { /* none */ }
  await sleep(500);

  // fail-closed malformed lock
  fs.writeFileSync(path.join(dataDir, 'service.lock.json'), '{bad');
  const l7 = launch(dirB);
  const c7 = await Promise.race([l7.exited, sleep(10000).then(() => 'timeout')]);
  check('stale/malformed lock fails closed, lock file preserved', c7 !== 0 && fs.readFileSync(path.join(dataDir, 'service.lock.json'), 'utf8') === '{bad', `code=${c7}`);
} catch (e) {
  check('smoke harness', false, String(e?.stack ?? e));
} finally {
  try { execFileSync('pkill', ['-f', root]); } catch { /* none */ }
  await new Promise((resolve) => updateMock.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
fs.mkdirSync(path.join(process.cwd(), '_extracted'), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), '_extracted', `smoke-${target}.json`), JSON.stringify({ target, platform: process.platform, arch: process.arch, node: process.version, at: new Date().toISOString(), results }, null, 2));
console.log(`\nSMOKE ${failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED'} (${results.length} checks)`);
process.exit(failed.length ? 1 : 0);
