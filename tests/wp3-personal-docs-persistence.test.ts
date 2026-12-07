import 'fake-indexeddb/auto';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db, exportLocalBackupPayload, resetAllLocalData } from '@/storage/db';
import {
  deletePersonalDocument,
  importPersonalDocumentFiles,
  linkPersonalDocument,
} from '@/lib/personalDocumentLibrary';
import {
  flushProgressMirrorNow,
  resetProgressSyncStateForTest,
  syncPersonalDocBlobToDisk,
  syncProgressOnStartup,
} from '@/storage/progressSync';
import { resolvePersonalDocsDir, resolveProgressDir } from '../scripts/user-data-paths.mjs';
import { createLocalProgressHandler } from '../scripts/user-progress-store.mjs';
import { createLocalPersonalDocsHandler } from '../scripts/user-personal-docs-store.mjs';

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('WP3 — Personal Document Binary Persistence Across Port/Origin Changes', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(async () => {
    resetProgressSyncStateForTest();
    try {
      window.localStorage.clear();
    } catch {
      // ignore
    }
    await resetAllLocalData();
  });

  afterAll(async () => {
    for (const srv of servers) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists PDF binary to disk outside user-progress.json, validates SHA-256 & path safety, survives origin switch, and propagates delete tombstones', async () => {
    const tempHome = makeTempDir('wp3-docs-');
    const progressDir = resolveProgressDir(tempHome);
    const personalDocsDir = resolvePersonalDocsDir(tempHome);
    const token = 'tok-wp3-docs';

    const progressHandler = createLocalProgressHandler({ progressDir, instanceToken: token });
    const docsHandler = createLocalPersonalDocsHandler({
      personalDocsDir,
      instanceToken: token,
      maxBytes: 1024 * 1024,
    });

    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (progressHandler(req, res, pathname)) return;
      if (docsHandler(req, res, pathname)) return;
      res.writeHead(404).end();
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const makeOriginFetch = (webPort: number) =>
      ((input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(input);
        if (urlStr === '/__dbstudio_runtime.json') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                app: 'db-studio',
                version: '1.0.0',
                instanceToken: token,
                localProgressSync: true,
                personalDocsSync: true,
                webPort,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return fetch(`${baseUrl}${urlStr}`, init);
      }) as typeof fetch;

    const originA = makeOriginFetch(4295);
    const originB = makeOriginFetch(4296);

    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n% Personal Study Notes\n%%EOF\n', 'utf8');
    const pdfHash = sha256Hex(pdfBytes);
    const pdfFile = new File([pdfBytes], 'on-tap-csdl.pdf', { type: 'application/pdf' });

    // Security checks on blob endpoint
    const badTraversal = await fetch(`${baseUrl}/api/local/personal-docs/blobs/..%2F..%2Fetc%2Fpasswd`, {
      method: 'GET',
      headers: { 'X-DBStudio-Instance-Token': token },
    });
    expect(badTraversal.status).toBe(400);

    const mismatchPut = await fetch(`${baseUrl}/api/local/personal-docs/blobs/${'0'.repeat(64)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-DBStudio-Instance-Token': token },
      body: pdfBytes,
    });
    expect(mismatchPut.status).toBe(400);

    const oversizedPut = await fetch(`${baseUrl}/api/local/personal-docs/blobs/${pdfHash}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-DBStudio-Instance-Token': token },
      body: Buffer.alloc(1024 * 1024 + 512, 65),
    });
    expect(oversizedPut.status).toBe(413);

    // 1. Import personal doc on Origin A, link it, sync blob + metadata
    await syncProgressOnStartup({ fetchImpl: originA });
    const imported = await importPersonalDocumentFiles([pdfFile]);
    expect(imported.imported).toBe(1);
    const docId = imported.records[0].docId;
    await linkPersonalDocument(docId, 'slide-khang-c4', 'manual');

    const syncedBlob = await syncPersonalDocBlobToDisk(imported.records[0].sha256, pdfFile, {
      fetchImpl: originA,
    });
    expect(syncedBlob).toBe(true);
    expect(fs.existsSync(path.join(personalDocsDir, 'blobs', `${imported.records[0].sha256}.bin`))).toBe(true);

    // Verify JSON progress payload contains metadata ONLY, NEVER raw binary blob!
    const backupPayload = await exportLocalBackupPayload();
    expect(backupPayload.tables.personalDocuments).toBeUndefined();
    expect(backupPayload.tables.personalDocumentsMeta).toHaveLength(1);
    expect(backupPayload.tables.personalDocumentsMeta?.[0]?.docId).toBe(docId);
    expect(backupPayload.tables.personalDocumentsMeta?.[0]?.linkedMaterialId).toBe('slide-khang-c4');

    const flushed = await flushProgressMirrorNow({ fetchImpl: originA, force: true });
    expect(flushed).toBe(true);

    // 2. Simulate port/origin switch -> fresh empty IndexedDB on Origin B
    await resetAllLocalData();
    resetProgressSyncStateForTest();
    expect(await db.personalDocuments.count()).toBe(0);

    const restored = await syncProgressOnStartup({ fetchImpl: originB });
    expect(restored.restoredFromDisk).toBe(true);

    const hydratedDoc = await db.personalDocuments.get(docId);
    expect(hydratedDoc).toBeDefined();
    expect(hydratedDoc?.fileName).toBe('on-tap-csdl.pdf');
    expect(hydratedDoc?.linkedMaterialId).toBe('slide-khang-c4');
    expect(hydratedDoc?.blob.size).toBe(pdfBytes.length);

    // 3. Delete doc on Origin B -> flush tombstone -> ensure deleted doc does NOT resurrect on stale merge!
    await deletePersonalDocument(docId);
    await flushProgressMirrorNow({ fetchImpl: originB, force: true, allowEmptyOverwrite: true });
    expect(await db.personalDocuments.get(docId)).toBeUndefined();

    // Syncing again must NOT resurrect the deleted document
    resetProgressSyncStateForTest();
    await syncProgressOnStartup({ fetchImpl: originB });
    expect(await db.personalDocuments.get(docId)).toBeUndefined();
  });
});
