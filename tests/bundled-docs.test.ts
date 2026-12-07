import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BUNDLED_DOCUMENTS_BY_ID,
  BUNDLED_DOCUMENTS_LIST,
  getBundledDocumentAssetUrl,
} from '@/data/bundledDocuments';
import { SOURCE_CATALOG_ENTRIES } from '@/data/sourceCatalog';
import {
  VISUAL_ASSETS_BY_ID,
  VISUAL_ASSETS_LIST,
  getVisualAssetUrl,
} from '@/data/visualAssets';
import { createBundledDocsHandler } from '../scripts/bundled-docs-server.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const BUNDLED_DIR = path.join(REPO_ROOT, 'bundled-docs');

describe('Bundled Original Documents & Loopback HTTP/Range Serving', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const handler = createBundledDocsHandler(BUNDLED_DIR);
    server = http.createServer((req, res) => {
      if (handler(req, res)) return;
      res.writeHead(404).end('Not handled');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected ephemeral TCP port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('contains exact 1:1 catalog entries in manifest.json and TypeScript manifest with exact disk files, SHA-256 parity, and separate QLChuyenBay/QLPhiCo mapping', () => {
    const manifestJson = JSON.parse(
      fs.readFileSync(path.join(BUNDLED_DIR, 'manifest.json'), 'utf8'),
    ) as { totalCount: number; entries: typeof BUNDLED_DOCUMENTS_LIST };

    expect(SOURCE_CATALOG_ENTRIES).toHaveLength(56);
    expect(BUNDLED_DOCUMENTS_LIST).toHaveLength(56);
    expect(manifestJson.totalCount).toBe(56);
    expect(manifestJson.entries).toHaveLength(56);

    const qlcb = BUNDLED_DOCUMENTS_BY_ID['lab-sample-qlchuyenbay'];
    expect(qlcb).toBeDefined();
    expect(qlcb.pageCount).toBe(2);
    expect(qlcb.convertedFromSourceFiles).toHaveLength(2);
    expect(qlcb.convertedFromSourceFiles?.[0]?.fileName).toContain('4aed0b71');
    expect(qlcb.convertedFromSourceFiles?.[1]?.fileName).toContain('3f3b3915');

    const qlpc = BUNDLED_DOCUMENTS_BY_ID['lab-sample-qlphico'];
    expect(qlpc).toBeDefined();
    expect(qlpc.originalFileName).toBe('QLPhiCo.pdf');
    expect(qlpc.sha256.startsWith('7e8949484874')).toBe(true);

    for (const cat of SOURCE_CATALOG_ENTRIES) {
      const bundled = BUNDLED_DOCUMENTS_BY_ID[cat.materialId];
      expect(bundled, `Missing bundled entry ${cat.materialId}`).toBeDefined();
      expect(bundled.distributionStatus).toBe('bundled_offline_ready');

      const diskPath = path.join(BUNDLED_DIR, bundled.relativePath);
      expect(fs.existsSync(diskPath), `Missing file on disk: ${diskPath}`).toBe(true);

      const bytes = fs.readFileSync(diskPath);
      expect(bytes.length).toBe(bundled.sizeBytes);

      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      expect(sha).toBe(bundled.sha256);
      if (cat.expectedSha256Prefix) {
        expect(sha.startsWith(cat.expectedSha256Prefix.toLowerCase())).toBe(true);
      }
      expect(getBundledDocumentAssetUrl(cat.materialId, 4)).toContain(`/bundled-docs/${cat.materialId}`);
    }
  });

  it('serves whitelisted PDF/JPG with inline disposition, HTTP 206 Range requests, and rejects path traversal with 404', async () => {
    const res = await fetch(`${baseUrl}/bundled-docs/exam-khang-gk`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toContain('inline; filename="exam-khang-gk.pdf"');
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // HTTP Range partial request (bytes=0-15)
    const rangeRes = await fetch(`${baseUrl}/bundled-docs/exam-khang-gk`, {
      headers: { Range: 'bytes=0-15' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toMatch(/^bytes 0-15\/\d+$/);
    const partial = Buffer.from(await rangeRes.arrayBuffer());
    expect(partial.length).toBe(16);
    expect(partial.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Image entry
    const imgRes = await fetch(`${baseUrl}/bundled-docs/exam-k55-ck-p2`);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/jpeg');

    // Path traversal / unknown materialId rejections -> 404
    for (const badPath of [
      '/bundled-docs/does-not-exist',
      '/bundled-docs/../package.json',
      '/bundled-docs/%2e%2e%2fpackage.json',
      '/bundled-docs/files/exam-khang-gk.pdf',
      '/bundled-docs/',
    ]) {
      const badRes = await fetch(`${baseUrl}${badPath}`);
      expect(badRes.status, `Expected 404 for ${badPath}`).toBe(404);
    }
  });

  it('validates 14/14 verified visual assets with SHA-256 parity and serves PNG/SVG/PDF while blocking traversal', async () => {
    const visualsDir = path.join(BUNDLED_DIR, 'visuals');
    const visManifest = JSON.parse(
      fs.readFileSync(path.join(visualsDir, 'manifest.json'), 'utf8'),
    ) as { totalCount: number; entries: typeof VISUAL_ASSETS_LIST };

    expect(VISUAL_ASSETS_LIST).toHaveLength(14);
    expect(visManifest.totalCount).toBe(14);
    expect(visManifest.entries).toHaveLength(14);

    for (const vis of VISUAL_ASSETS_LIST) {
      expect(VISUAL_ASSETS_BY_ID[vis.assetId]).toBeDefined();
      expect(vis.fidelityStatus).toBe('verified');
      expect(vis.questionIds.length).toBeGreaterThan(0);

      const pngBytes = fs.readFileSync(path.join(visualsDir, vis.originalPath));
      const svgBytes = fs.readFileSync(path.join(visualsDir, vis.reconstructedSvgPath));
      const pdfBytes = fs.readFileSync(path.join(visualsDir, vis.pdfPath));

      expect(crypto.createHash('sha256').update(pngBytes).digest('hex')).toBe(vis.originalSha256);
      expect(crypto.createHash('sha256').update(svgBytes).digest('hex')).toBe(vis.svgSha256);
      expect(crypto.createHash('sha256').update(pdfBytes).digest('hex')).toBe(vis.pdfSha256);

      expect(getVisualAssetUrl(vis.assetId, 'original')).toBe(`/bundled-docs/visuals/original/${vis.assetId}`);
      expect(getVisualAssetUrl(vis.assetId, 'reconstructed')).toBe(`/bundled-docs/visuals/reconstructed/${vis.assetId}`);
      expect(getVisualAssetUrl(vis.assetId, 'pdf')).toBe(`/bundled-docs/visuals/pdf/${vis.assetId}`);
    }

    const pngRes = await fetch(`${baseUrl}/bundled-docs/visuals/original/vis-hash-mod5`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');

    const svgRes = await fetch(`${baseUrl}/bundled-docs/visuals/reconstructed/vis-hash-mod5`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(await svgRes.text()).toContain('<svg');

    const pdfRes = await fetch(`${baseUrl}/bundled-docs/visuals/pdf/vis-hash-mod5`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await pdfRes.arrayBuffer()).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    for (const badVisualPath of [
      '/bundled-docs/visuals/original/does-not-exist',
      '/bundled-docs/visuals/badkind/vis-hash-mod5',
      '/bundled-docs/visuals/original/../manifest.json',
      '/bundled-docs/visuals/original/%2e%2e%2fmanifest.json',
    ]) {
      const badRes = await fetch(`${baseUrl}${badVisualPath}`);
      expect(badRes.status, `Expected 404 for ${badVisualPath}`).toBe(404);
    }
  });
});
