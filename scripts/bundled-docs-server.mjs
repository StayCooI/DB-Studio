import fs from 'node:fs';
import path from 'node:path';

function encodeRfc5987(value) {
  return encodeURIComponent(value).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Serves ONLY whitelisted original documents registered in bundled-docs/manifest.json
 * under GET/HEAD /bundled-docs/:materialId and whitelisted visual assets registered in
 * bundled-docs/visuals/manifest.json under GET/HEAD /bundled-docs/visuals/:kind/:assetId
 * with safe path containment and HTTP Range support.
 */
export function createBundledDocsHandler(bundledDocsRoot) {
  const resolvedRoot = path.resolve(bundledDocsRoot);
  const manifestPath = path.join(resolvedRoot, 'manifest.json');
  const filesRoot = path.join(resolvedRoot, 'files');
  const visualsRoot = path.join(resolvedRoot, 'visuals');
  const visualsManifestPath = path.join(visualsRoot, 'manifest.json');

  let cachedManifest = null;
  let cachedVisualsManifest = null;
  const loadManifestMap = () => {
    if (cachedManifest) return cachedManifest;
    if (!fs.existsSync(manifestPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
      const map = new Map();
      for (const entry of entries) {
        if (entry && typeof entry.materialId === 'string' && typeof entry.relativePath === 'string') {
          map.set(entry.materialId, entry);
        }
      }
      cachedManifest = map;
      return cachedManifest;
    } catch {
      return null;
    }
  };

  const loadVisualsManifestMap = () => {
    if (cachedVisualsManifest) return cachedVisualsManifest;
    if (!fs.existsSync(visualsManifestPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(visualsManifestPath, 'utf8'));
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
      const map = new Map();
      for (const entry of entries) {
        if (entry && typeof entry.assetId === 'string') {
          map.set(entry.assetId, entry);
        }
      }
      cachedVisualsManifest = map;
      return cachedVisualsManifest;
    } catch {
      return null;
    }
  };

  function serveContainedFile(request, response, targetPath, baseHeaders) {
    let stat;
    try {
      stat = fs.statSync(targetPath);
    } catch {
      response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
      return true;
    }
    if (!stat.isFile()) {
      response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
      return true;
    }

    const totalSize = stat.size;
    const rangeHeader = request.headers?.range;
    if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
      const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!rangeMatch || (!rangeMatch[1] && !rangeMatch[2])) {
        response.writeHead(416, {
          ...baseHeaders,
          'Content-Range': `bytes */${totalSize}`,
        }).end();
        return true;
      }

      let start;
      let end;
      if (!rangeMatch[1] && rangeMatch[2]) {
        const suffixLen = Number(rangeMatch[2]);
        start = Math.max(0, totalSize - suffixLen);
        end = totalSize - 1;
      } else {
        start = Number(rangeMatch[1]);
        end = rangeMatch[2] ? Number(rangeMatch[2]) : totalSize - 1;
      }

      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        start >= totalSize
      ) {
        response.writeHead(416, {
          ...baseHeaders,
          'Content-Range': `bytes */${totalSize}`,
        }).end();
        return true;
      }

      end = Math.min(end, totalSize - 1);
      response.writeHead(206, {
        ...baseHeaders,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      });
      if (request.method === 'HEAD') {
        response.end();
      } else {
        fs.createReadStream(targetPath, { start, end }).pipe(response);
      }
      return true;
    }

    response.writeHead(200, {
      ...baseHeaders,
      'Content-Length': String(totalSize),
    });
    if (request.method === 'HEAD') {
      response.end();
    } else {
      fs.createReadStream(targetPath).pipe(response);
    }
    return true;
  }

  return function handleBundledDocsRequest(request, response) {
    let urlPathname;
    try {
      urlPathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    } catch {
      return false;
    }

    if (!urlPathname.startsWith('/bundled-docs/')) {
      return false;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'X-Content-Type-Options': 'nosniff' }).end();
      return true;
    }

    if (urlPathname.startsWith('/bundled-docs/visuals/')) {
      const rest = urlPathname.slice('/bundled-docs/visuals/'.length);
      const parts = rest.split('/');
      if (parts.length !== 2) {
        response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
        return true;
      }
      const [kind, assetId] = parts;
      if (
        !['original', 'reconstructed', 'pdf'].includes(kind) ||
        !assetId ||
        !/^[a-z0-9._-]+$/i.test(assetId) ||
        assetId.includes('..')
      ) {
        response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
        return true;
      }
      const visMap = loadVisualsManifestMap();
      const visEntry = visMap?.get(assetId);
      if (!visEntry) {
        response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
        return true;
      }
      const relAssetPath =
        kind === 'original'
          ? visEntry.originalPath
          : kind === 'reconstructed'
            ? visEntry.reconstructedSvgPath
            : visEntry.pdfPath;
      if (typeof relAssetPath !== 'string' || !relAssetPath) {
        response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
        return true;
      }
      const targetPath = path.resolve(visualsRoot, relAssetPath);
      if (!targetPath.startsWith(`${visualsRoot}${path.sep}`)) {
        response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
        return true;
      }
      const contentType =
        kind === 'original'
          ? 'image/png'
          : kind === 'reconstructed'
            ? 'image/svg+xml; charset=utf-8'
            : 'application/pdf';
      const safeExt = path.extname(targetPath) || '';
      const baseHeaders = {
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': `inline; filename="${assetId}-${kind}${safeExt}"`,
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
      };
      return serveContainedFile(request, response, targetPath, baseHeaders);
    }

    const rawId = urlPathname.slice('/bundled-docs/'.length);
    if (
      !rawId ||
      rawId.includes('/') ||
      rawId.includes('\\') ||
      rawId.includes('..') ||
      rawId.includes('\0') ||
      !/^[a-z0-9._-]+$/i.test(rawId)
    ) {
      response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
      return true;
    }

    const manifestMap = loadManifestMap();
    const entry = manifestMap?.get(rawId);
    if (!entry) {
      response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
      return true;
    }

    const targetPath = path.resolve(resolvedRoot, entry.relativePath);
    if (!targetPath.startsWith(`${filesRoot}${path.sep}`)) {
      response.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end('Not found');
      return true;
    }

    const safeExt = path.extname(targetPath) || '';
    const asciiFallbackName = `${entry.materialId}${safeExt}`;
    const originalFileName = String(entry.originalFileName || asciiFallbackName).replace(/[\r\n"]/g, '_');

    const baseHeaders = {
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': `inline; filename="${asciiFallbackName}"; filename*=UTF-8''${encodeRfc5987(originalFileName)}`,
      'Content-Type': entry.mimeType || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    };
    return serveContainedFile(request, response, targetPath, baseHeaders);
  };
}
