import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from './user-data-paths.mjs';

export const MAX_PERSONAL_DOC_BYTES = 50 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;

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

export function resolvePersonalDocBlobPath(personalDocsDir, sha256) {
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
    const err = new Error('Invalid SHA-256 document identifier (expected 64 lowercase hex characters)');
    err.code = 'ERR_INVALID_SHA256';
    throw err;
  }
  const blobsDir = path.resolve(personalDocsDir, 'blobs');
  const candidate = path.resolve(blobsDir, `${sha256}.bin`);
  if (!candidate.startsWith(`${blobsDir}${path.sep}`)) {
    const err = new Error('Disallowed personal document path');
    err.code = 'ERR_INVALID_PATH';
    throw err;
  }
  return { blobsDir, blobPath: candidate };
}

function writeBinaryExclusiveAtomic(targetPath, buffer, { platform = process.platform } = {}) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`,
  );
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  try {
    let offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close failure
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmpPath, targetPath);
  if (platform !== 'win32') {
    fs.chmodSync(targetPath, 0o600);
  }
}

export function writePersonalDocBlobAtomic(
  personalDocsDir,
  expectedSha256,
  buffer,
  { maxBytes = MAX_PERSONAL_DOC_BYTES, platform = process.platform } = {},
) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Expected Buffer for personal document blob');
  }
  if (buffer.length === 0) {
    const err = new Error('Empty personal document blob is not allowed');
    err.code = 'ERR_EMPTY_BLOB';
    throw err;
  }
  if (buffer.length > maxBytes) {
    const err = new Error(`Personal document exceeds ${maxBytes} bytes`);
    err.code = 'ERR_DOC_TOO_LARGE';
    throw err;
  }

  const { blobsDir, blobPath } = resolvePersonalDocBlobPath(personalDocsDir, expectedSha256);
  const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualSha !== expectedSha256) {
    const err = new Error(`SHA-256 mismatch: expected ${expectedSha256}, computed ${actualSha}`);
    err.code = 'ERR_HASH_MISMATCH';
    throw err;
  }

  ensurePrivateDir(personalDocsDir, { platform });
  ensurePrivateDir(blobsDir, { platform });

  if (fs.existsSync(blobPath)) {
    const stat = fs.lstatSync(blobPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      const err = new Error('Refusing symlinked personal document blob');
      err.code = 'ERR_INVALID_PATH';
      throw err;
    }
    const existingHash = crypto.createHash('sha256').update(fs.readFileSync(blobPath)).digest('hex');
    if (existingHash === expectedSha256) {
      return { written: false, deduplicated: true, sha256: expectedSha256, bytes: stat.size, path: blobPath };
    }
  }

  writeBinaryExclusiveAtomic(blobPath, buffer, { platform });
  return { written: true, deduplicated: false, sha256: expectedSha256, bytes: buffer.length, path: blobPath };
}

export function readPersonalDocBlobStat(personalDocsDir, sha256) {
  const { blobPath } = resolvePersonalDocBlobPath(personalDocsDir, sha256);
  if (!fs.existsSync(blobPath)) {
    return { exists: false, size: 0, path: blobPath };
  }
  const stat = fs.lstatSync(blobPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    const err = new Error('Refusing symlinked personal document blob');
    err.code = 'ERR_INVALID_PATH';
    throw err;
  }
  return { exists: true, size: stat.size, path: blobPath };
}

export function deletePersonalDocBlob(personalDocsDir, sha256) {
  const { blobPath } = resolvePersonalDocBlobPath(personalDocsDir, sha256);
  try {
    fs.unlinkSync(blobPath);
    return { deleted: true };
  } catch (err) {
    if (err?.code === 'ENOENT') return { deleted: false };
    throw err;
  }
}

export function sanitizeInlineFileName(nameHint = '') {
  const base = path.basename(String(nameHint || 'document'));
  const clean = base.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  return clean || 'document';
}

export function detectInlineContentType(filePath, nameHint = '') {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(16);
      const readBytes = fs.readSync(fd, header, 0, header.length, 0);
      if (readBytes >= 5 && header.subarray(0, 5).toString('ascii') === '%PDF-') {
        return 'application/pdf';
      }
      if (
        readBytes >= 8 &&
        header[0] === 0x89 &&
        header[1] === 0x50 &&
        header[2] === 0x4e &&
        header[3] === 0x47 &&
        header[4] === 0x0d &&
        header[5] === 0x0a &&
        header[6] === 0x1a &&
        header[7] === 0x0a
      ) {
        return 'image/png';
      }
      if (readBytes >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
        return 'image/jpeg';
      }
      if (
        readBytes >= 6 &&
        (header.subarray(0, 6).toString('ascii') === 'GIF87a' ||
          header.subarray(0, 6).toString('ascii') === 'GIF89a')
      ) {
        return 'image/gif';
      }
      if (
        readBytes >= 12 &&
        header.subarray(0, 4).toString('ascii') === 'RIFF' &&
        header.subarray(8, 12).toString('ascii') === 'WEBP'
      ) {
        return 'image/webp';
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Fall back to allowlisted extension checks if header peek fails.
  }

  const ext = path.extname(String(nameHint || '')).toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.txt':
    case '.sql':
    case '.md':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Loopback-only HTTP handler for `/api/local/personal-docs/blobs/:sha256`
 * (`HEAD`, `GET`, `PUT`, `DELETE`) and same-origin inline viewing
 * `/api/local/personal-docs/view/:sha256` (`HEAD`, `GET`),
 * gated strictly on loopback + Host/Origin + instanceToken.
 */
export function createLocalPersonalDocsHandler({
  personalDocsDir,
  instanceToken,
  maxBytes = MAX_PERSONAL_DOC_BYTES,
  platform = process.platform,
}) {
  const PREFIX = '/api/local/personal-docs/blobs/';
  const VIEW_PREFIX = '/api/local/personal-docs/view/';

  return function handleLocalPersonalDocs(request, response, pathname) {
    const isBlobRoute = pathname.startsWith(PREFIX);
    const isViewRoute = pathname.startsWith(VIEW_PREFIX);
    if (!isBlobRoute && !isViewRoute) {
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

    let requestUrl = null;
    try {
      requestUrl = new URL(request.url ?? pathname, 'http://127.0.0.1');
    } catch {
      requestUrl = null;
    }

    const headerToken = Array.isArray(request.headers['x-dbstudio-instance-token'])
      ? request.headers['x-dbstudio-instance-token'][0]
      : request.headers['x-dbstudio-instance-token'];
    const queryToken = isViewRoute ? requestUrl?.searchParams.get('token') : null;
    const providedToken = headerToken || queryToken;
    if (!timingSafeTokenMatch(instanceToken, providedToken)) {
      sendJson(response, 403, { ok: false, error: 'Invalid or missing X-DBStudio-Instance-Token' });
      return true;
    }

    const rawSuffix = pathname.slice(isViewRoute ? VIEW_PREFIX.length : PREFIX.length);
    let sha256 = rawSuffix;
    let pathNameHint = '';
    if (isViewRoute) {
      const parts = rawSuffix.split('/');
      if (parts.length > 2) {
        sendJson(response, 400, { ok: false, code: 'ERR_INVALID_SHA256', error: 'Invalid SHA-256 document ID' });
        return true;
      }
      sha256 = parts[0] ?? '';
      pathNameHint = parts[1] ?? '';
    }
    if (!SHA256_RE.test(sha256)) {
      sendJson(response, 400, { ok: false, code: 'ERR_INVALID_SHA256', error: 'Invalid SHA-256 document ID' });
      return true;
    }

    if (isViewRoute && request.method !== 'HEAD' && request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'HEAD, GET' });
      return true;
    }

    if (request.method === 'HEAD' || request.method === 'GET') {
      let info;
      try {
        info = readPersonalDocBlobStat(personalDocsDir, sha256);
      } catch (err) {
        sendJson(response, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid blob path' });
        return true;
      }
      if (!info.exists) {
        sendJson(response, 404, { ok: false, error: 'Personal document blob not found' });
        return true;
      }

      const nameHint = requestUrl?.searchParams.get('name') || pathNameHint || '';
      const contentType = isViewRoute
        ? detectInlineContentType(info.path, nameHint)
        : 'application/octet-stream';
      const baseHeaders = {
        'Accept-Ranges': 'bytes',
        'Cache-Control': isViewRoute ? 'private, no-store' : 'no-store',
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        ...(isViewRoute
          ? { 'Content-Disposition': `inline; filename="${sanitizeInlineFileName(nameHint || `${sha256.slice(0, 12)}.pdf`)}"` }
          : {}),
      };

      const rangeHeader = request.headers.range;
      if (rangeHeader && info.size > 0) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
        if (!match) {
          response.writeHead(416, { 'Content-Range': `bytes */${info.size}`, 'Cache-Control': 'no-store' }).end();
          return true;
        }
        let start = match[1] ? Number(match[1]) : 0;
        let end = match[2] ? Number(match[2]) : info.size - 1;
        if (!match[1] && match[2]) {
          const suffixLen = Number(match[2]);
          start = Math.max(0, info.size - suffixLen);
          end = info.size - 1;
        }
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end >= info.size) {
          response.writeHead(416, { 'Content-Range': `bytes */${info.size}`, 'Cache-Control': 'no-store' }).end();
          return true;
        }
        response.writeHead(206, {
          ...baseHeaders,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${info.size}`,
        });
        if (request.method === 'HEAD') response.end();
        else fs.createReadStream(info.path, { start, end }).pipe(response);
        return true;
      }

      response.writeHead(200, {
        ...baseHeaders,
        'Content-Length': String(info.size),
      });
      if (request.method === 'HEAD') response.end();
      else fs.createReadStream(info.path).pipe(response);
      return true;
    }

    if (request.method === 'DELETE') {
      try {
        const res = deletePersonalDocBlob(personalDocsDir, sha256);
        sendJson(response, 200, { ok: true, deleted: res.deleted });
      } catch (err) {
        sendJson(response, 500, { ok: false, error: err instanceof Error ? err.message : 'Failed to delete blob' });
      }
      return true;
    }

    if (request.method !== 'PUT') {
      sendJson(response, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'HEAD, GET, PUT, DELETE' });
      return true;
    }

    const declaredLength = Number(request.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      sendJson(response, 413, { ok: false, code: 'ERR_DOC_TOO_LARGE', error: 'Personal document too large' });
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
        sendJson(response, 413, { ok: false, code: 'ERR_DOC_TOO_LARGE', error: 'Personal document too large' });
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (rejected || response.writableEnded) return;
      const buffer = Buffer.concat(chunks, totalBytes);
      try {
        const res = writePersonalDocBlobAtomic(personalDocsDir, sha256, buffer, { maxBytes, platform });
        sendJson(response, 200, {
          ok: true,
          written: res.written,
          deduplicated: res.deduplicated,
          sha256: res.sha256,
          bytes: res.bytes,
        });
      } catch (err) {
        if (err?.code === 'ERR_DOC_TOO_LARGE') {
          sendJson(response, 413, { ok: false, code: err.code, error: err.message });
          return;
        }
        if (err?.code === 'ERR_HASH_MISMATCH' || err?.code === 'ERR_EMPTY_BLOB' || err?.code === 'ERR_INVALID_SHA256') {
          sendJson(response, 400, { ok: false, code: err.code, error: err.message });
          return;
        }
        sendJson(response, 500, { ok: false, error: err instanceof Error ? err.message : 'Failed to store blob' });
      }
    });
    request.on('error', () => {
      if (!response.writableEnded) {
        sendJson(response, 400, { ok: false, error: 'Request stream failed' });
      }
    });
    return true;
  };
}
