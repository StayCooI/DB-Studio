import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPersonalDocInlineViewUrl,
  fetchPersonalDocBlobFromDisk,
  inferPersonalDocMimeTypeFromBytes,
} from '@/storage/progressSync';
import {
  createLocalPersonalDocsHandler,
  writePersonalDocBlobAtomic,
} from '../scripts/user-personal-docs-store.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('WP8: Personal PDF Inline View HTTP Route & ck-20191 Metadata Closure', () => {
  it('serves stored PDF blobs via /view/:sha256 with inline Content-Disposition, application/pdf, 206 Range, and strict token guard', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbstudio-wp8-pdf-'));
    tempDirs.push(tmpDir);
    const token = 'wp8-test-token-12345';
    const pdfBytes = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
      'utf8',
    );
    const sha256 = crypto.createHash('sha256').update(pdfBytes).digest('hex');
    writePersonalDocBlobAtomic(tmpDir, sha256, pdfBytes);

    const handler = createLocalPersonalDocsHandler({
      personalDocsDir: tmpDir,
      instanceToken: token,
    });

    const server = http.createServer((req, res) => {
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
      if (!handler(req, res, pathname)) {
        res.writeHead(404).end('Not found');
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Missing/invalid token must be rejected cleanly with 403
      const noTokenRes = await fetch(`${baseUrl}/api/local/personal-docs/view/${sha256}`);
      expect(noTokenRes.status).toBe(403);

      // Valid token HEAD returns inline PDF headers
      const validViewUrl = `${baseUrl}/api/local/personal-docs/view/${sha256}?token=${encodeURIComponent(token)}&name=De-Thi%20Test.pdf`;
      const headRes = await fetch(validViewUrl, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('content-type')).toBe('application/pdf');
      expect(headRes.headers.get('content-disposition')).toBe('inline; filename="De-Thi_Test.pdf"');
      expect(headRes.headers.get('accept-ranges')).toBe('bytes');

      // Valid Range GET returns 206 Partial Content for PDFium streaming
      const rangeRes = await fetch(validViewUrl, {
        headers: { Range: 'bytes=0-15' },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('content-type')).toBe('application/pdf');
      expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-15/${pdfBytes.length}`);
      const slice = Buffer.from(await rangeRes.arrayBuffer());
      expect(slice.toString('utf8')).toBe(pdfBytes.subarray(0, 16).toString('utf8'));

      const validNamedUrl = `${baseUrl}/api/local/personal-docs/view/${sha256}/De-Thi_Test.pdf?token=${encodeURIComponent(token)}`;
      const namedHead = await fetch(validNamedUrl, { method: 'HEAD' });
      expect(namedHead.status).toBe(200);
      expect(namedHead.headers.get('content-type')).toBe('application/pdf');
      expect(namedHead.headers.get('content-disposition')).toBe('inline; filename="De-Thi_Test.pdf"');

      // Full GET restores byte-for-byte PDF
      const fullRes = await fetch(validViewUrl);
      expect(fullRes.status).toBe(200);
      const body = Buffer.from(await fullRes.arrayBuffer());
      expect(body.equals(pdfBytes)).toBe(true);

      // Rehydrating via fetchPersonalDocBlobFromDisk preserves application/pdf type even if caller passed octet-stream
      const runtime = {
        available: true,
        version: '1.0.0',
        buildSha: 'wp8-test',
        candidateId: 'rc',
        target: 'darwin-arm64',
        contentVersion: 'test',
        storageSchemaVersion: 8,
        instanceToken: token,
        localProgressSync: true,
        personalDocsSync: true,
        previewMode: false,
        profileId: 'prof-test',
        webPort: addr.port,
      };
      const builtUrl = await buildPersonalDocInlineViewUrl(sha256, 'sample.pdf', { runtime });
      expect(builtUrl).toContain(`/api/local/personal-docs/view/${sha256}`);
      expect(builtUrl).toContain(`token=${encodeURIComponent(token)}`);

      const recoveredBlob = await fetchPersonalDocBlobFromDisk(sha256, 'application/octet-stream', {
        runtime,
        fetchImpl: (input, init) => fetch(typeof input === 'string' ? `${baseUrl}${input}` : input, init),
      });
      expect(recoveredBlob).not.toBeNull();
      expect(recoveredBlob?.type).toBe('application/pdf');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('infers PDF MIME type from %PDF- magic header and configures DocumentViewerScreen with iframe HTTP view + fallback', () => {
    const rawPdf = Buffer.from('%PDF-1.7\nhello', 'utf8');
    expect(inferPersonalDocMimeTypeFromBytes(rawPdf, 'application/octet-stream')).toBe('application/pdf');
    expect(inferPersonalDocMimeTypeFromBytes(Buffer.from('plain text'), 'application/octet-stream', 'notes.pdf')).toBe(
      'application/pdf',
    );

    const viewerSrc = readFileSync(
      path.join(process.cwd(), 'src/features/documents/DocumentViewerScreen.tsx'),
      'utf8',
    );
    expect(viewerSrc).toContain('buildPersonalDocInlineViewUrl');
    expect(viewerSrc).toContain('<iframe');
    expect(viewerSrc).not.toContain('<object');
  });

  it('reconciles ck-20191 verified count (16) and completenessNote without stale 14 reference', () => {
    const manifests = JSON.parse(
      readFileSync(path.join(process.cwd(), 'data/questions/final/real/exam-manifests.json'), 'utf8'),
    ) as Array<{
      examId: string;
      recoveredQuestionCount: number;
      verifiedQuestionCount: number;
      orderedQuestionIds: string[];
      completenessNote: string;
    }>;

    const ck20191 = manifests.find((m) => m.examId === 'ck-20191');
    expect(ck20191).toBeDefined();
    expect(ck20191?.orderedQuestionIds).toHaveLength(16);
    expect(ck20191?.recoveredQuestionCount).toBe(16);
    expect(ck20191?.verifiedQuestionCount).toBe(16);
    expect(ck20191?.completenessNote).toContain('16 mục xác minh');
    expect(ck20191?.completenessNote).not.toContain('14 mục');
  });
});
