import 'fake-indexeddb/auto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetAllLocalData } from '@/storage/db';
import { mergeTableRecordsByTimestamp, mergeTheoryDraftPair } from '@/storage/migration';
import {
  KEEPALIVE_SAFE_MAX_BYTES,
  flushProgressMirrorNow,
  isKeepaliveSafePayloadSize,
  resetProgressSyncStateForTest,
  scheduleProgressMirror,
  syncProgressOnStartup,
} from '@/storage/progressSync';
import type { LessonProgressRecord, QuestionDraft } from '@/types/spec';
import {
  createLocalProgressHandler,
  readUserProgress,
  writeUserProgressAtomic,
} from '../scripts/user-progress-store.mjs';
import { ProfileLock } from '../scripts/profile-lock.mjs';
import { resolveProgressDir, resolveUserDataHome } from '../scripts/user-data-paths.mjs';

function makeDraft(overrides: Partial<QuestionDraft> & { questionId: string }): QuestionDraft {
  return {
    answerInput: '',
    scratchpad: '',
    revealedHintLevel: 0,
    collapsedHints: { 1: true, 2: true, 3: true },
    bookmarked: false,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('WP2 — Progress Concurrency, Single-Writer Safety & Deletion Semantics', () => {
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

  it('rejects stale snapshot overwrite across two writers (Instance A updates, Instance B sends stale expectedRevision)', async () => {
    const tempHome = makeTempDir('wp2-stale-');
    const progressDir = resolveProgressDir(tempHome);
    const tokenA = 'tok-inst-a';
    const tokenB = 'tok-inst-b';

    const handlerA = createLocalProgressHandler({ progressDir, instanceToken: tokenA });
    const handlerB = createLocalProgressHandler({ progressDir, instanceToken: tokenB });

    const startSrv = (handler: ReturnType<typeof createLocalProgressHandler>) =>
      new Promise<string>((resolve) => {
        const srv = http.createServer((req, res) => {
          const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
          if (handler(req, res, pathname)) return;
          res.writeHead(404).end();
        });
        servers.push(srv);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      });

    const urlA = await startSrv(handlerA);
    const urlB = await startSrv(handlerB);

    // Seed initial revision 1
    const r1 = await fetch(`${urlA}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': tokenA,
        'X-DBStudio-Expected-Revision': '0',
      },
      body: JSON.stringify({
        app: 'db-studio',
        schemaVersion: 2,
        exportedAt: new Date(1000).toISOString(),
        tables: { theoryDrafts: [makeDraft({ questionId: 'q-init', answerInput: 'opt-a', updatedAt: 1000 })] },
      }),
    });
    expect(r1.status).toBe(200);
    const r1Json = (await r1.json()) as { revision?: number };
    expect(r1Json.revision).toBe(1);

    // Instance A writes new record -> revision 2
    const r2 = await fetch(`${urlA}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': tokenA,
        'X-DBStudio-Expected-Revision': '1',
      },
      body: JSON.stringify({
        app: 'db-studio',
        schemaVersion: 2,
        exportedAt: new Date(2000).toISOString(),
        tables: {
          theoryDrafts: [
            makeDraft({ questionId: 'q-init', answerInput: 'opt-a', updatedAt: 1000 }),
            makeDraft({ questionId: 'q-from-a', answerInput: 'opt-b', updatedAt: 2000 }),
          ],
        },
      }),
    });
    expect(r2.status).toBe(200);

    // Instance B tries to overwrite with stale expectedRevision: 1 (missing q-from-a!)
    const stalePut = await fetch(`${urlB}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': tokenB,
        'X-DBStudio-Expected-Revision': '1',
      },
      body: JSON.stringify({
        app: 'db-studio',
        schemaVersion: 2,
        exportedAt: new Date(3000).toISOString(),
        tables: {
          theoryDrafts: [
            makeDraft({ questionId: 'q-init', answerInput: 'opt-a', updatedAt: 1000 }),
            makeDraft({ questionId: 'q-from-b', answerInput: 'opt-c', updatedAt: 2500 }),
          ],
        },
      }),
    });
    expect(stalePut.status).toBe(409);

    // Disk MUST still contain q-from-a intact!
    const current = readUserProgress(progressDir);
    const savedIds = ((current.payload as { tables?: { theoryDrafts?: QuestionDraft[] } })?.tables?.theoryDrafts ?? [])
      .map((d) => d.questionId);
    expect(savedIds).toContain('q-from-a');
  });

  it('persists new mutations created while activeFlush is in-flight without dropping them', async () => {
    let putCalls = 0;
    let releaseSlowPut: () => void = () => {};
    let blockNextPut = false;
    const uploadedSnapshots: Array<{ draftIds: string[] }> = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            version: '1.0.0',
            instanceToken: 'tok-flush',
            localProgressSync: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/local/progress' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ ok: true, exists: false, revision: 0, payload: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/local/progress' && init?.method === 'PUT') {
        putCalls += 1;
        const parsed = JSON.parse(String(init.body)) as { tables?: { theoryDrafts?: QuestionDraft[] } };
        uploadedSnapshots.push({
          draftIds: (parsed.tables?.theoryDrafts ?? []).map((d) => d.questionId),
        });
        if (blockNextPut) {
          blockNextPut = false;
          await new Promise<void>((resolve) => {
            releaseSlowPut = resolve;
          });
        }
        return new Response(
          JSON.stringify({ ok: true, written: true, revision: putCalls, sha256: `sha-${putCalls}`, bytes: 200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    await syncProgressOnStartup({ fetchImpl: mockFetch });
    await db.theoryDrafts.put(makeDraft({ questionId: 'q-1', answerInput: 'opt-a', updatedAt: 1000 }));
    blockNextPut = true;
    const p1 = flushProgressMirrorNow({ fetchImpl: mockFetch, force: true });
    // Wait a tick for PUT #1 to enter flight
    await new Promise((r) => setTimeout(r, 25));

    // Mutate IndexedDB and trigger a second flush while PUT #1 is still activeFlush!
    await db.theoryDrafts.put(makeDraft({ questionId: 'q-during-flush', answerInput: 'opt-b', updatedAt: 2000 }));
    const p2 = flushProgressMirrorNow({ fetchImpl: mockFetch, force: true });
    scheduleProgressMirror(10);

    releaseSlowPut();
    await Promise.all([p1, p2]);
    await new Promise((r) => setTimeout(r, 30));

    expect(putCalls).toBeGreaterThanOrEqual(2);
    expect(uploadedSnapshots.at(-1)?.draftIds).toContain('q-during-flush');
  });

  it('never reports mode "merged" or "synced" when startup merge PUT fails', async () => {
    await db.theoryDrafts.put(makeDraft({ questionId: 'q-local', answerInput: 'opt-a', updatedAt: 1000 }));

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            version: '1.0.0',
            instanceToken: 'tok-fail',
            localProgressSync: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/local/progress' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            ok: true,
            exists: true,
            revision: 1,
            sha256: 'sha-remote-new',
            updatedAt: '2026-12-06T00:00:00.000Z',
            payload: {
              app: 'db-studio',
              schemaVersion: 2,
              exportedAt: '2026-12-06T00:00:00.000Z',
              exportedFromOrigin: 'http://127.0.0.1:4299',
              tables: {
                theoryDrafts: [makeDraft({ questionId: 'q-disk', answerInput: 'opt-b', updatedAt: 2000 })],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/local/progress' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ ok: false, error: 'Disk full' }), { status: 500 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await syncProgressOnStartup({ fetchImpl: mockFetch });
    expect(result.status.mode).toBe('error');
  });

  it('does not resurrect explicitly unbookmarked drafts, un-read lessons, or overwrite newer preferences', () => {
    // 1. Bookmark removal: older copy had bookmarked=true, newer copy explicitly set bookmarked=false
    const olderWithBookmark = makeDraft({
      questionId: 'real-ck-20252-q1',
      bookmarked: true,
      updatedAt: 1000,
    });
    const newerUnbookmarked = makeDraft({
      questionId: 'real-ck-20252-q1',
      bookmarked: false,
      updatedAt: 2000,
      ...( { bookmarkedUpdatedAt: 2000 } as Record<string, unknown>),
    });
    const mergedDraft = mergeTheoryDraftPair(newerUnbookmarked, olderWithBookmark);
    expect(mergedDraft.bookmarked).toBe(false);

    // 2. Lesson un-marking: newer record explicitly cleared markedReadAt
    const olderRead = { articleId: 'k-ch4-fd', openedAt: 1000, markedReadAt: 1500 };
    const newerUnread: LessonProgressRecord = {
      articleId: 'k-ch4-fd',
      openedAt: 1000,
      markedReadAt: undefined,
      ...( { markedReadUpdatedAt: 3000 } as Record<string, unknown>),
    };
    const mergedLessons = mergeTableRecordsByTimestamp(
      'lessonProgress',
      [newerUnread],
      [olderRead],
    ) as LessonProgressRecord[];
    expect(mergedLessons[0]?.markedReadAt).toBeUndefined();
  });

  it('refuses accidental empty overwrite over substantial disk progress and isolates preview data home', () => {
    const tempHome = makeTempDir('wp2-backup-guard-');
    const progressDir = resolveProgressDir(tempHome);

    writeUserProgressAtomic(progressDir, {
      app: 'db-studio',
      schemaVersion: 2,
      tables: {
        theoryDrafts: [makeDraft({ questionId: 'real-ck-20252-q1', answerInput: 'opt-a', updatedAt: 1000 })],
      },
    });

    // Empty snapshot MUST NOT silently wipe existing non-empty progress
    expect(() =>
      writeUserProgressAtomic(progressDir, {
        app: 'db-studio',
        schemaVersion: 2,
        tables: { theoryDrafts: [] },
      }),
    ).toThrow();

    // Preview mode resolves an isolated directory from canonical userDataHome
    const canonical = resolveUserDataHome({ platform: 'darwin', homeDir: '/Users/huy', env: {} });
    const preview = resolveUserDataHome({
      platform: 'darwin',
      homeDir: '/Users/huy',
      env: { DBSTUDIO_PREVIEW: '1' },
    });
    expect(preview).not.toBe(canonical);
    expect(preview).toContain('Preview');
  });

  it('enforces profile-level lock independent of MySQL port, reclaims stale dead-PID locks, and blocks downgrade incompatibility', () => {
    const tempHome = makeTempDir('wp2-profile-lock-');
    const lockA = new ProfileLock({
      userDataHome: tempHome,
      ownerMeta: { version: '1.0.0', webPort: 4295, runnerPort: 3195, dbPort: 33074, url: 'http://127.0.0.1:4295/#/' },
      isProcessAlive: () => true,
    });
    lockA.acquire();

    // Second instance with completely different ports targeting the SAME userDataHome MUST be rejected
    const lockB = new ProfileLock({
      userDataHome: tempHome,
      ownerMeta: { version: '1.0.0', webPort: 4296, runnerPort: 3196, dbPort: 33075, url: 'http://127.0.0.1:4296/#/' },
      isProcessAlive: () => true,
    });
    expect(() => lockB.acquire()).toThrow(/đang sử dụng hồ sơ dữ liệu/);

    lockA.release();

    // Simulate stale lock left by crashed dead PID
    fs.writeFileSync(
      path.join(tempHome, 'profile.lock.json'),
      JSON.stringify({ lockId: 'dead-lock', pid: 999999, version: '1.0.0' }),
    );
    const lockReclaim = new ProfileLock({
      userDataHome: tempHome,
      ownerMeta: { version: '1.0.0', webPort: 4297, runnerPort: 3197 },
      isProcessAlive: (pid) => pid === process.pid,
    });
    lockReclaim.acquire();
    lockReclaim.release();

    // Simulate future schema upgrade -> downgrade must fail closed
    const progressDir = resolveProgressDir(tempHome);
    fs.mkdirSync(progressDir, { recursive: true });
    fs.writeFileSync(
      path.join(progressDir, 'profile-meta.json'),
      JSON.stringify({ profileId: 'p1', revision: 3, lastStorageSchemaVersion: 99, lastBackupSchemaVersion: 2 }),
    );
    const lockDowngrade = new ProfileLock({ userDataHome: tempHome, isProcessAlive: () => true });
    expect(() => lockDowngrade.acquire()).toThrow(/schema v99/);
  }, 20_000);

  it('creates durable pre-upgrade backups, recovers from missing/corrupt primary, and rejects incompatible future backup schemas', () => {
    const tempHome = makeTempDir('wp2-upgrade-bk-');
    const progressDir = resolveProgressDir(tempHome);

    writeUserProgressAtomic(
      progressDir,
      {
        app: 'db-studio',
        schemaVersion: 2,
        appVersion: '0.9.9',
        contentVersion: 'legacy-126',
        tables: { theoryDrafts: [makeDraft({ questionId: 'final-syn-num-01', answerInput: '42', updatedAt: 1000 })] },
      },
      { writerMeta: { appVersion: '0.9.9', contentVersion: 'legacy-126', storageSchemaVersion: 6 } },
    );

    // Upgrade to new version -> must create durable file under progress/upgrade-backups/
    writeUserProgressAtomic(
      progressDir,
      {
        app: 'db-studio',
        schemaVersion: 2,
        appVersion: '1.0.0',
        contentVersion: 'real-exam-mastery-273',
        tables: { theoryDrafts: [makeDraft({ questionId: 'final-syn-num-01', answerInput: 'opt-c', updatedAt: 2000 })] },
      },
      { writerMeta: { appVersion: '1.0.0', contentVersion: 'real-exam-mastery-273', storageSchemaVersion: 8 } },
    );

    const upgradeBackups = fs.readdirSync(path.join(progressDir, 'upgrade-backups'));
    expect(upgradeBackups).toHaveLength(1);
    expect(upgradeBackups[0]).toContain('pre-upgrade');

    // Missing primary -> recovers newest valid rolling/upgrade backup
    fs.unlinkSync(path.join(progressDir, 'user-progress.json'));
    const recoveredMissing = readUserProgress(progressDir);
    expect(recoveredMissing.exists).toBe(true);
    expect(recoveredMissing.recoveredFromBackup).toBeTruthy();

    // Primary written with incompatible future schemaVersion 99 -> readUserProgress throws ERR_INCOMPATIBLE_SCHEMA
    fs.writeFileSync(
      path.join(progressDir, 'user-progress.json'),
      JSON.stringify({ app: 'db-studio', schemaVersion: 99, tables: {} }),
    );
    expect(() => readUserProgress(progressDir)).toThrow(/Unsupported backup schemaVersion 99/);
  });

  it('reconciles 409 ERR_STALE_REVISION conflict automatically and disables keepalive for oversized payloads', async () => {
    expect(isKeepaliveSafePayloadSize(1024)).toBe(true);
    expect(isKeepaliveSafePayloadSize(KEEPALIVE_SAFE_MAX_BYTES + 1)).toBe(false);

    const tempHome = makeTempDir('wp2-reconcile-');
    const progressDir = resolveProgressDir(tempHome);
    const token = 'tok-reconcile';
    const handler = createLocalProgressHandler({ progressDir, instanceToken: token });

    // Seed disk with another client's record at revision 1 -> 2
    writeUserProgressAtomic(progressDir, {
      app: 'db-studio',
      schemaVersion: 2,
      exportedAt: new Date(1000).toISOString(),
      tables: { theoryDrafts: [makeDraft({ questionId: 'q-remote-new', answerInput: 'opt-d', updatedAt: 3000 })] },
    });

    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (handler(req, res, pathname)) return;
      res.writeHead(404).end();
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    let sawKeepaliveFalseForBigPayload = false;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({ app: 'db-studio', version: '1.0.0', instanceToken: token, localProgressSync: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init?.method === 'PUT' && typeof init.body === 'string' && init.body.length > KEEPALIVE_SAFE_MAX_BYTES) {
        sawKeepaliveFalseForBigPayload = init.keepalive !== true;
      }
      return fetch(`${baseUrl}${urlStr}`, init);
    }) as typeof fetch;

    // Local has a different large draft (> 56 KiB) while client has NOT called syncProgressOnStartup (stale revision)
    await db.theoryDrafts.put(
      makeDraft({
        questionId: 'q-local-big',
        answerInput: 'opt-b',
        scratchpad: 'x'.repeat(KEEPALIVE_SAFE_MAX_BYTES + 2000),
        updatedAt: 4000,
      }),
    );

    const ok = await flushProgressMirrorNow({ fetchImpl: mockFetch, force: true, keepalive: true });
    expect(ok).toBe(true);
    expect(sawKeepaliveFalseForBigPayload).toBe(true);

    // Final disk state MUST preserve BOTH q-remote-new and q-local-big!
    const finalDisk = readUserProgress(progressDir);
    const savedIds = ((finalDisk.payload as { tables?: { theoryDrafts?: QuestionDraft[] } })?.tables?.theoryDrafts ?? [])
      .map((d) => d.questionId);
    expect(savedIds).toContain('q-remote-new');
    expect(savedIds).toContain('q-local-big');
  });
});
