import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from './user-data-paths.mjs';

export const MAX_PROGRESS_BYTES = 15 * 1024 * 1024;
export const DEFAULT_MAX_BACKUPS = 5;
export const PROGRESS_FILENAME = 'user-progress.json';
export const PROFILE_META_FILENAME = 'profile-meta.json';
export const SUPPORTED_BACKUP_SCHEMA_VERSION = 2;

let backupSeq = 0;

function sha256Utf8(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function parseJsonPlainObject(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Progress payload must be a JSON object');
  }
  return parsed;
}

function assertCompatiblePayloadSchema(payload, supportedBackupSchemaVersion = SUPPORTED_BACKUP_SCHEMA_VERSION) {
  if (
    typeof payload.schemaVersion === 'number' &&
    (payload.schemaVersion < 1 || payload.schemaVersion > supportedBackupSchemaVersion)
  ) {
    const err = new Error(
      `Unsupported backup schemaVersion ${payload.schemaVersion} (supported <= ${supportedBackupSchemaVersion})`,
    );
    err.code = 'ERR_INCOMPATIBLE_SCHEMA';
    throw err;
  }
}

function countSubstantialRecords(payload) {
  const tables = payload?.tables;
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) return 0;
  let count = 0;
  for (const [name, rows] of Object.entries(tables)) {
    if (name === 'preferences' || !Array.isArray(rows)) continue;
    if (name === 'personalDocumentsMeta') {
      count += rows.filter((r) => r && typeof r.deletedAt !== 'number').length;
    } else {
      count += rows.length;
    }
  }
  return count;
}

function getProgressPath(progressDir) {
  return path.join(progressDir, PROGRESS_FILENAME);
}

function getProfileMetaPath(progressDir) {
  return path.join(progressDir, PROFILE_META_FILENAME);
}

function getBackupsDir(progressDir) {
  return path.join(progressDir, 'backups');
}

function getUpgradeBackupsDir(progressDir) {
  return path.join(progressDir, 'upgrade-backups');
}

function listBackupsNewestFirst(backupsDir) {
  try {
    return fs
      .readdirSync(backupsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith('user-progress.') && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }
}

function listUpgradeBackupsNewestFirst(upgradeDir) {
  try {
    return fs
      .readdirSync(upgradeDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith('pre-upgrade.') && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }
}

function readProfileMeta(progressDir) {
  const metaPath = getProfileMetaPath(progressDir);
  try {
    if (!fs.existsSync(metaPath)) return null;
    const raw = fs.readFileSync(metaPath, 'utf8');
    return parseJsonPlainObject(raw);
  } catch {
    return null;
  }
}

function writeFileExclusiveAtomic(targetPath, content, { platform = process.platform } = {}) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`,
  );
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close error on failure path
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmpPath, targetPath);
  if (platform !== 'win32') {
    fs.chmodSync(targetPath, 0o600);
  }
}

function createBackupAndPrune(progressDir, previousRaw, { maxBackups = DEFAULT_MAX_BACKUPS, platform = process.platform } = {}) {
  const backupsDir = getBackupsDir(progressDir);
  if (maxBackups <= 0) {
    for (const oldName of listBackupsNewestFirst(backupsDir)) {
      try {
        fs.unlinkSync(path.join(backupsDir, oldName));
      } catch {
        // ignore prune error
      }
    }
    return 0;
  }

  ensurePrivateDir(backupsDir, { platform });
  backupSeq = (backupSeq + 1) % 1000000;
  const stamp = String(Date.now()).padStart(15, '0');
  const seq = String(backupSeq).padStart(6, '0');
  const rand = crypto.randomBytes(3).toString('hex');
  const backupName = `user-progress.${stamp}-${seq}-${rand}.json`;
  writeFileExclusiveAtomic(path.join(backupsDir, backupName), previousRaw, { platform });

  const allBackups = listBackupsNewestFirst(backupsDir);
  for (const staleName of allBackups.slice(maxBackups)) {
    try {
      fs.unlinkSync(path.join(backupsDir, staleName));
    } catch {
      // ignore prune error
    }
  }
  return Math.min(allBackups.length, maxBackups);
}

function createUpgradeBackup(progressDir, previousRaw, previousMeta, { platform = process.platform } = {}) {
  const upgradeDir = getUpgradeBackupsDir(progressDir);
  ensurePrivateDir(upgradeDir, { platform });
  const stamp = String(Date.now()).padStart(15, '0');
  const prevVersion = String(previousMeta?.lastAppVersion || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_');
  const rand = crypto.randomBytes(3).toString('hex');
  const filename = `pre-upgrade.${stamp}.${prevVersion}.${rand}.json`;
  writeFileExclusiveAtomic(path.join(upgradeDir, filename), previousRaw, { platform });
  return filename;
}

export function readUserProgress(progressDir, { supportedBackupSchemaVersion = SUPPORTED_BACKUP_SCHEMA_VERSION } = {}) {
  const targetPath = getProgressPath(progressDir);
  const backupsDir = getBackupsDir(progressDir);
  const upgradeDir = getUpgradeBackupsDir(progressDir);
  const meta = readProfileMeta(progressDir);

  if (fs.existsSync(targetPath)) {
    try {
      const stat = fs.statSync(targetPath);
      const raw = fs.readFileSync(targetPath, 'utf8');
      const payload = parseJsonPlainObject(raw);
      assertCompatiblePayloadSchema(payload, supportedBackupSchemaVersion);
      return {
        exists: true,
        profileId: meta?.profileId ?? null,
        revision: typeof meta?.revision === 'number' ? meta.revision : 1,
        snapshotId: meta?.snapshotId ?? null,
        payload,
        raw,
        sha256: sha256Utf8(raw),
        bytes: Buffer.byteLength(raw, 'utf8'),
        updatedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : new Date(stat.mtimeMs).toISOString(),
        path: targetPath,
      };
    } catch (primaryError) {
      if (primaryError?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
        throw primaryError;
      }
      // Corrupt primary JSON -> fall through to compatible backup recovery below
      let incompatibleBackupError = null;
      const candidates = [
        ...listBackupsNewestFirst(backupsDir).map((name) => ({ name, dir: backupsDir })),
        ...listUpgradeBackupsNewestFirst(upgradeDir).map((name) => ({ name, dir: upgradeDir })),
      ];
      for (const { name, dir } of candidates) {
        const backupPath = path.join(dir, name);
        try {
          const stat = fs.statSync(backupPath);
          const raw = fs.readFileSync(backupPath, 'utf8');
          const payload = parseJsonPlainObject(raw);
          assertCompatiblePayloadSchema(payload, supportedBackupSchemaVersion);
          return {
            exists: true,
            profileId: meta?.profileId ?? null,
            revision: typeof meta?.revision === 'number' ? meta.revision : 1,
            snapshotId: meta?.snapshotId ?? null,
            payload,
            raw,
            sha256: sha256Utf8(raw),
            bytes: Buffer.byteLength(raw, 'utf8'),
            updatedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : new Date(stat.mtimeMs).toISOString(),
            path: targetPath,
            recoveredFromBackup: name,
          };
        } catch (bkErr) {
          if (bkErr?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
            incompatibleBackupError = bkErr;
          }
        }
      }
      if (incompatibleBackupError) {
        throw incompatibleBackupError;
      }
      throw primaryError;
    }
  }

  // Primary missing -> attempt recovery from rolling or upgrade backups if any exist
  let incompatibleBackupError = null;
  const candidates = [
    ...listBackupsNewestFirst(backupsDir).map((name) => ({ name, dir: backupsDir })),
    ...listUpgradeBackupsNewestFirst(upgradeDir).map((name) => ({ name, dir: upgradeDir })),
  ];
  for (const { name, dir } of candidates) {
    const backupPath = path.join(dir, name);
    try {
      const stat = fs.statSync(backupPath);
      const raw = fs.readFileSync(backupPath, 'utf8');
      const payload = parseJsonPlainObject(raw);
      assertCompatiblePayloadSchema(payload, supportedBackupSchemaVersion);
      return {
        exists: true,
        profileId: meta?.profileId ?? null,
        revision: typeof meta?.revision === 'number' ? meta.revision : 1,
        snapshotId: meta?.snapshotId ?? null,
        payload,
        raw,
        sha256: sha256Utf8(raw),
        bytes: Buffer.byteLength(raw, 'utf8'),
        updatedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : new Date(stat.mtimeMs).toISOString(),
        path: targetPath,
        recoveredFromBackup: name,
      };
    } catch (bkErr) {
      if (bkErr?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
        incompatibleBackupError = bkErr;
      }
    }
  }
  if (incompatibleBackupError) {
    throw incompatibleBackupError;
  }

  return {
    exists: false,
    profileId: meta?.profileId ?? null,
    revision: 0,
    snapshotId: null,
    payload: null,
    raw: null,
    sha256: null,
    bytes: 0,
    updatedAt: null,
    path: targetPath,
  };
}

export function writeUserProgressAtomic(
  progressDir,
  payloadOrRaw,
  {
    maxBackups = DEFAULT_MAX_BACKUPS,
    maxBytes = MAX_PROGRESS_BYTES,
    platform = process.platform,
    expectedRevision,
    allowEmptyOverwrite = false,
    writerMeta,
    supportedBackupSchemaVersion = SUPPORTED_BACKUP_SCHEMA_VERSION,
  } = {},
) {
  let serialized;
  let parsedIncoming;
  if (typeof payloadOrRaw === 'string') {
    parsedIncoming = parseJsonPlainObject(payloadOrRaw);
    serialized = payloadOrRaw;
  } else {
    if (!payloadOrRaw || typeof payloadOrRaw !== 'object' || Array.isArray(payloadOrRaw)) {
      const err = new Error('Progress payload must be a plain object');
      err.code = 'ERR_INVALID_PROGRESS_PAYLOAD';
      throw err;
    }
    parsedIncoming = payloadOrRaw;
    serialized = `${JSON.stringify(payloadOrRaw, null, 2)}\n`;
  }

  assertCompatiblePayloadSchema(parsedIncoming, supportedBackupSchemaVersion);

  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > maxBytes) {
    const err = new Error(`Progress payload exceeds ${maxBytes} bytes (got ${bytes})`);
    err.code = 'ERR_PROGRESS_TOO_LARGE';
    throw err;
  }

  ensurePrivateDir(progressDir, { platform });
  const targetPath = getProgressPath(progressDir);
  const backupsDir = getBackupsDir(progressDir);
  const newSha256 = sha256Utf8(serialized);

  const existingMeta = readProfileMeta(progressDir);
  let previousRaw = null;
  let previousParsed = null;
  if (fs.existsSync(targetPath)) {
    try {
      previousRaw = fs.readFileSync(targetPath, 'utf8');
      previousParsed = parseJsonPlainObject(previousRaw);
      assertCompatiblePayloadSchema(previousParsed, supportedBackupSchemaVersion);
    } catch (prevErr) {
      if (prevErr?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
        throw prevErr;
      }
      previousRaw = null;
      previousParsed = null;
    }
  }

  const hasPrimary = Boolean(previousRaw && previousParsed);
  const currentRevision =
    typeof existingMeta?.revision === 'number'
      ? existingMeta.revision
      : hasPrimary
        ? 1
        : 0;
  const profileId =
    typeof existingMeta?.profileId === 'string' && existingMeta.profileId
      ? existingMeta.profileId
      : crypto.randomUUID();

  // Optimistic concurrency / stale snapshot protection
  if (expectedRevision !== undefined) {
    const expectedOk =
      currentRevision === 0
        ? expectedRevision === null || expectedRevision === 0
        : expectedRevision === currentRevision;
    if (!expectedOk) {
      const err = new Error(
        `Stale progress snapshot rejected (expected revision ${expectedRevision}, current revision ${currentRevision})`,
      );
      err.code = 'ERR_STALE_REVISION';
      err.currentRevision = currentRevision;
      err.currentSha256 = previousRaw ? sha256Utf8(previousRaw) : null;
      err.currentPayload = previousParsed;
      throw err;
    }
  }

  // Guard against empty/corrupt snapshot wiping substantial existing progress
  if (hasPrimary && !allowEmptyOverwrite) {
    const prevCount = countSubstantialRecords(previousParsed);
    const nextCount = countSubstantialRecords(parsedIncoming);
    if (prevCount > 0 && nextCount === 0) {
      const err = new Error(
        `Refused to overwrite ${prevCount} progress records with an empty snapshot without explicit reset`,
      );
      err.code = 'ERR_EMPTY_OVERWRITE_REFUSED';
      err.currentRevision = currentRevision;
      throw err;
    }
  }

  if (previousRaw && sha256Utf8(previousRaw) === newSha256) {
    return {
      written: false,
      unchanged: true,
      profileId,
      revision: currentRevision,
      snapshotId: existingMeta?.snapshotId ?? null,
      sha256: newSha256,
      bytes,
      path: targetPath,
      backupsKept: listBackupsNewestFirst(backupsDir).length,
    };
  }

  // Create durable pre-upgrade backup when appVersion, contentVersion, or storageSchemaVersion advances
  if (hasPrimary && previousRaw) {
    const prevAppVer = existingMeta?.lastAppVersion ?? previousParsed?.appVersion ?? null;
    const prevContentVer = existingMeta?.lastContentVersion ?? previousParsed?.contentVersion ?? null;
    const prevStorageVer = existingMeta?.lastStorageSchemaVersion ?? null;
    const nextAppVer = writerMeta?.appVersion ?? parsedIncoming.appVersion ?? null;
    const nextContentVer = writerMeta?.contentVersion ?? parsedIncoming.contentVersion ?? null;
    const nextStorageVer = writerMeta?.storageSchemaVersion ?? null;

    const versionChanged =
      (prevAppVer && nextAppVer && prevAppVer !== nextAppVer) ||
      (prevContentVer && nextContentVer && prevContentVer !== nextContentVer) ||
      (prevStorageVer && nextStorageVer && prevStorageVer !== nextStorageVer);

    if (versionChanged) {
      createUpgradeBackup(progressDir, previousRaw, { lastAppVersion: prevAppVer }, { platform });
    }
  }

  let backupsKept = listBackupsNewestFirst(backupsDir).length;
  // Never rotate corrupt/invalid previous primary into backups
  if (hasPrimary && previousRaw && previousRaw.trim().length > 0) {
    backupsKept = createBackupAndPrune(progressDir, previousRaw, { maxBackups, platform });
  }

  writeFileExclusiveAtomic(targetPath, serialized, { platform });

  const nextRevision = currentRevision + 1;
  const snapshotId = crypto.randomUUID();
  const nextMeta = {
    profileId,
    revision: nextRevision,
    snapshotId,
    lastAppVersion: writerMeta?.appVersion ?? parsedIncoming.appVersion ?? existingMeta?.lastAppVersion ?? null,
    lastContentVersion: writerMeta?.contentVersion ?? parsedIncoming.contentVersion ?? existingMeta?.lastContentVersion ?? null,
    lastStorageSchemaVersion: writerMeta?.storageSchemaVersion ?? existingMeta?.lastStorageSchemaVersion ?? null,
    lastBackupSchemaVersion: typeof parsedIncoming.schemaVersion === 'number'
      ? parsedIncoming.schemaVersion
      : (existingMeta?.lastBackupSchemaVersion ?? 2),
    lastBuildSha: writerMeta?.buildSha ?? existingMeta?.lastBuildSha ?? null,
    updatedAt: new Date().toISOString(),
  };
  writeFileExclusiveAtomic(getProfileMetaPath(progressDir), `${JSON.stringify(nextMeta, null, 2)}\n`, { platform });

  return {
    written: true,
    unchanged: false,
    profileId,
    revision: nextRevision,
    snapshotId,
    sha256: newSha256,
    bytes,
    path: targetPath,
    backupsKept,
  };
}

function sendJson(response, statusCode, body, extraHeaders = {}) {
  const json = JSON.stringify(body);
  response.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  response.end(json);
}

function isLoopbackRemote(remoteAddress) {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
}

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader) return true;
  const normalized = String(hostHeader).trim().toLowerCase();
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(normalized);
}

function isAllowedOriginHeader(originHeader) {
  if (!originHeader) return true;
  try {
    const parsed = new URL(String(originHeader));
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

function timingSafeTokenMatch(expectedToken, providedToken) {
  if (typeof expectedToken !== 'string' || !expectedToken || typeof providedToken !== 'string' || !providedToken) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const providedBuf = Buffer.from(providedToken, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Loopback-only HTTP handler for `/api/local/progress` (`GET` and `PUT`) gated by
 * the per-instance token exposed on same-origin `/__dbstudio_runtime.json`.
 */
export function createLocalProgressHandler({
  progressDir,
  instanceToken,
  maxBytes = MAX_PROGRESS_BYTES,
  maxBackups = DEFAULT_MAX_BACKUPS,
  platform = process.platform,
  writerMeta,
  supportedBackupSchemaVersion = SUPPORTED_BACKUP_SCHEMA_VERSION,
}) {
  // Serialize concurrent HTTP writes within this server process so two simultaneous PUTs never race.
  let writeQueue = Promise.resolve();

  return function handleLocalProgress(request, response, pathname) {
    if (pathname !== '/api/local/progress') {
      return false;
    }

    if (!isLoopbackRemote(request.socket?.remoteAddress)) {
      sendJson(response, 403, { ok: false, error: 'Loopback address required' });
      return true;
    }

    if (!isAllowedHostHeader(request.headers.host) || !isAllowedOriginHeader(request.headers.origin)) {
      sendJson(response, 403, { ok: false, error: 'Disallowed Host or Origin header' });
      return true;
    }

    const headerToken = Array.isArray(request.headers['x-dbstudio-instance-token'])
      ? request.headers['x-dbstudio-instance-token'][0]
      : request.headers['x-dbstudio-instance-token'];
    if (!timingSafeTokenMatch(instanceToken, headerToken)) {
      sendJson(response, 403, { ok: false, error: 'Invalid or missing X-DBStudio-Instance-Token' });
      return true;
    }

    if (request.method === 'GET') {
      try {
        const result = readUserProgress(progressDir, { supportedBackupSchemaVersion });
        sendJson(response, 200, {
          ok: true,
          exists: result.exists,
          profileId: result.profileId,
          revision: result.revision,
          snapshotId: result.snapshotId,
          sha256: result.sha256,
          bytes: result.bytes,
          updatedAt: result.updatedAt,
          recoveredFromBackup: result.recoveredFromBackup ?? null,
          payload: result.payload,
        });
      } catch (err) {
        if (err?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
          sendJson(response, 422, { ok: false, code: err.code, error: err.message });
          return true;
        }
        sendJson(response, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to read progress store',
        });
      }
      return true;
    }

    if (request.method !== 'PUT') {
      sendJson(response, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'GET, PUT' });
      return true;
    }

    const declaredLength = Number(request.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      sendJson(response, 413, { ok: false, error: 'Payload too large' });
      request.resume();
      return true;
    }

    const chunks = [];
    let totalBytes = 0;
    let rejected = false;

    request.on('data', (chunk) => {
      if (rejected) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        rejected = true;
        sendJson(response, 413, { ok: false, error: 'Payload too large' });
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });

    request.on('end', () => {
      if (rejected || response.writableEnded) return;
      const bodyText = Buffer.concat(chunks, totalBytes).toString('utf8');
      let parsed;
      try {
        parsed = parseJsonPlainObject(bodyText);
      } catch {
        sendJson(response, 400, { ok: false, error: 'Body must be a valid JSON object' });
        return;
      }

      const expectedHeaderRaw = Array.isArray(request.headers['x-dbstudio-expected-revision'])
        ? request.headers['x-dbstudio-expected-revision'][0]
        : request.headers['x-dbstudio-expected-revision'];
      const allowEmptyHeaderRaw = Array.isArray(request.headers['x-dbstudio-allow-empty'])
        ? request.headers['x-dbstudio-allow-empty'][0]
        : request.headers['x-dbstudio-allow-empty'];
      const allowEmptyOverwrite = allowEmptyHeaderRaw === '1' || allowEmptyHeaderRaw === 'true';

      writeQueue = writeQueue.then(async () => {
        if (response.writableEnded) return;
        let expectedRevision;
        if (expectedHeaderRaw !== undefined && expectedHeaderRaw !== '') {
          const parsedRev = Number(expectedHeaderRaw);
          if (!Number.isInteger(parsedRev) || parsedRev < 0) {
            sendJson(response, 400, { ok: false, error: 'Invalid X-DBStudio-Expected-Revision header' });
            return;
          }
          expectedRevision = parsedRev;
        } else {
          // If primary already exists and caller sent no expectedRevision header, require it (prevent blind overwrite)
          const curMeta = readProfileMeta(progressDir);
          const hasPrimary = fs.existsSync(getProgressPath(progressDir));
          if (hasPrimary || (curMeta && typeof curMeta.revision === 'number' && curMeta.revision > 0)) {
            expectedRevision = -1; // forces ERR_STALE_REVISION with current snapshot for reconciliation
          }
        }

        try {
          const result = writeUserProgressAtomic(progressDir, parsed, {
            maxBackups,
            maxBytes,
            platform,
            expectedRevision,
            allowEmptyOverwrite,
            writerMeta,
            supportedBackupSchemaVersion,
          });
          sendJson(response, 200, {
            ok: true,
            written: result.written,
            unchanged: result.unchanged,
            profileId: result.profileId,
            revision: result.revision,
            snapshotId: result.snapshotId,
            sha256: result.sha256,
            bytes: result.bytes,
            backupsKept: result.backupsKept,
          });
        } catch (err) {
          if (err?.code === 'ERR_PROGRESS_TOO_LARGE') {
            sendJson(response, 413, { ok: false, code: err.code, error: err.message });
            return;
          }
          if (err?.code === 'ERR_STALE_REVISION') {
            sendJson(response, 409, {
              ok: false,
              code: err.code,
              error: err.message,
              currentRevision: err.currentRevision,
              currentSha256: err.currentSha256,
              currentPayload: err.currentPayload,
            });
            return;
          }
          if (err?.code === 'ERR_EMPTY_OVERWRITE_REFUSED') {
            sendJson(response, 409, {
              ok: false,
              code: err.code,
              error: err.message,
              currentRevision: err.currentRevision,
            });
            return;
          }
          if (err?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
            sendJson(response, 422, { ok: false, code: err.code, error: err.message });
            return;
          }
          sendJson(response, 500, {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to persist user progress',
          });
        }
      });
    });

    request.on('error', () => {
      if (!response.writableEnded) {
        sendJson(response, 400, { ok: false, error: 'Request stream failed' });
      }
    });

    return true;
  };
}
