import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncConflict } from '@shared/localDataContract';
import {
  APP_EDITION_NAME,
  APP_VERSION,
} from '@shared/localDataContract';
import {
  checkGitHubUpdates,
  compareSemver,
  evaluateGitHubReleasesPayload,
  isNewerVersion,
  parseSemver,
  resolvePlatformTarget,
  shouldRunDailyUpdateCheck,
} from '@shared/updateChecker';
import { RELEASE_PROFILE } from '../src/config/releaseProfile.ts';
import { loadDataServiceConfig } from '../server/src/config.ts';
import { openAndMigrateDatabase } from '../server/src/db/migrations.ts';
import { buildDataServiceServer } from '../server/src/http/app.ts';
import { ProcessLock } from '../server/src/instanceLock.ts';
import { ensureDataDirectories } from '../server/src/paths.ts';
import { LearningDataRepository } from '../server/src/repository.ts';
import { DataServiceApiError, DataServiceClient } from '../src/storage/dataServiceClient.ts';
import type { CacheMetaState, LocalMigrationMarker, PendingOutboxOp } from '../src/storage/db.ts';
import {
  PersistentStorageManager,
  type OutboxPersistence,
} from '../src/storage/syncManager.ts';
import type { QuestionDraft } from '../src/types/spec.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dbstudio-p502-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeDraft(questionId: string, answerInput: string, updatedAt = 1000): QuestionDraft {
  return {
    questionId,
    answerInput,
    scratchpad: '',
    selfCheckedRubricIds: [],
    revealedHintLevel: 0,
    collapsedHints: { 1: false, 2: false, 3: false },
    bookmarked: false,
    updatedAt,
  };
}

function createDeferred<T = void>() {
  let resolve!: (val: T | PromiseLike<T>) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class SharedProfileOutbox implements OutboxPersistence {
  meta: CacheMetaState | undefined;
  pendingOps = new Map<string, PendingOutboxOp>();
  conflicts = new Map<string, SyncConflict>();
  markers = new Map<string, LocalMigrationMarker>();

  async loadAll() {
    return {
      meta: this.meta ? structuredClone(this.meta) : undefined,
      pendingOps: Array.from(this.pendingOps.values()).map((op) => structuredClone(op)),
      conflicts: Array.from(this.conflicts.values()).map((c) => structuredClone(c)),
    };
  }

  async saveMeta(meta: CacheMetaState) {
    const mergedSeq = Math.max(this.meta?.lastOpSeq ?? 0, meta.lastOpSeq ?? 0);
    this.meta = structuredClone({ ...meta, lastOpSeq: mergedSeq });
  }

  async putPendingOp(
    op: PendingOutboxOp,
    meta?: CacheMetaState,
    options: { allowCrossTabOverwrite?: boolean } = {},
  ) {
    const existing = this.pendingOps.get(op.opKey);
    if (existing) {
      const sameTab = !existing.tabId || !op.tabId || existing.tabId === op.tabId;
      if (
        sameTab &&
        existing.opSeq !== undefined &&
        op.opSeq !== undefined &&
        existing.opSeq > op.opSeq
      ) {
        return;
      }
      if (!sameTab && options.allowCrossTabOverwrite === false) {
        return;
      }
    }
    this.pendingOps.set(op.opKey, structuredClone(op));
    if (meta) {
      const mergedSeq = Math.max(
        this.meta?.lastOpSeq ?? 0,
        meta.lastOpSeq ?? 0,
        op.opSeq ?? 0,
      );
      this.meta = structuredClone({ ...meta, lastOpSeq: mergedSeq });
    }
  }

  async deletePendingOp(opKey: string, expectedOpSeq?: number, expectedOpId?: string) {
    const existing = this.pendingOps.get(opKey);
    if (!existing) return;
    if (
      expectedOpId !== undefined &&
      existing.opId !== undefined &&
      existing.opId !== expectedOpId
    ) {
      return;
    }
    if (
      expectedOpSeq !== undefined &&
      existing.opSeq !== undefined &&
      existing.opSeq !== expectedOpSeq
    ) {
      return;
    }
    this.pendingOps.delete(opKey);
  }

  async commitConflictAndClearPending(
    opKey: string,
    expectedOpSeq: number | undefined,
    conflict: SyncConflict,
    expectedOpId?: string,
  ) {
    const existing = this.pendingOps.get(opKey);
    if (
      existing &&
      expectedOpId !== undefined &&
      existing.opId !== undefined &&
      existing.opId !== expectedOpId
    ) {
      throw new Error('NEWER_OP_QUEUED');
    }
    if (
      existing &&
      expectedOpSeq !== undefined &&
      existing.opSeq !== undefined &&
      existing.opSeq !== expectedOpSeq
    ) {
      throw new Error('NEWER_OP_QUEUED');
    }
    this.conflicts.set(conflict.conflictId, structuredClone(conflict));
    this.pendingOps.delete(opKey);
  }

  async putConflict(conflict: SyncConflict) {
    this.conflicts.set(conflict.conflictId, structuredClone(conflict));
  }

  async deleteConflict(conflictId: string) {
    this.conflicts.delete(conflictId);
  }

  async getMigrationMarker(markerKey: string) {
    const m = this.markers.get(markerKey);
    return m ? structuredClone(m) : undefined;
  }

  async putMigrationMarker(marker: LocalMigrationMarker) {
    this.markers.set(marker.markerKey, structuredClone(marker));
  }

  async clearAllAfterReset(meta: CacheMetaState) {
    this.pendingOps.clear();
    this.conflicts.clear();
    this.meta = structuredClone(meta);
  }

  async clearOnReplaceImport(meta: CacheMetaState) {
    this.pendingOps.clear();
    this.conflicts.clear();
    this.meta = structuredClone(meta);
  }
}

async function createTestServer(
  baseDir: string,
  extraEnv: Record<string, string> = {},
) {
  const config = loadDataServiceConfig({
    env: {
      DBSTUDIO_DATA_DIR: baseDir,
      DBSTUDIO_DATA_PORT: '0',
      DBSTUDIO_DATA_SESSION_TOKEN: 'p502-test-token-' + Math.random().toString(36).slice(2),
      ...extraEnv,
    },
  });
  ensureDataDirectories(config.paths);
  const opened = await openAndMigrateDatabase({
    dbFilePath: config.paths.dbFilePath,
    backupsDir: config.paths.backupsDir,
    platform: config.paths.platform,
  });
  const repo = new LearningDataRepository({
    db: opened.db,
    paths: config.paths,
    schemaStatus: opened.schemaStatus,
    schemaVersion: opened.schemaVersion,
    supportedSchemaVersion: opened.supportedSchemaVersion,
    schemaMessage: opened.schemaMessage,
  });
  const srv = buildDataServiceServer(config, repo);
  const bound = await srv.listen();
  return {
    config,
    opened,
    repo,
    baseUrl: `http://${bound.host}:${bound.port}`,
    port: bound.port,
    close: async () => {
      await srv.close();
      if (opened.db.isOpen) opened.db.close();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 5.0.2 — Section 8 Storage Safety Audit', () => {
  it('8.A: Two tabs sharing the same IndexedDB outbox never collide on opId/opSeq or delete each other’s pending operations', async () => {
    const dir = makeTempDir();
    const srv = await createTestServer(dir);
    try {
      const sharedOutbox = new SharedProfileOutbox();
      const client1 = new DataServiceClient(srv.baseUrl);
      const client2 = new DataServiceClient(srv.baseUrl);

      const tab1 = new PersistentStorageManager(client1, {
        clientId: 'shared-chrome-profile',
        outbox: sharedOutbox,
      });
      const tab2 = new PersistentStorageManager(client2, {
        clientId: 'shared-chrome-profile',
        outbox: sharedOutbox,
      });

      expect(tab1.tabId).not.toBe(tab2.tabId);

      await Promise.all([tab1.initialize(), tab2.initialize()]);

      // Hold Tab 1's saveTheoryDraft HTTP request in-flight
      const tab1Dispatched = createDeferred<void>();
      const tab1Gate = createDeferred<void>();
      const origSave1 = client1.saveTheoryDraft.bind(client1);
      vi.spyOn(client1, 'saveTheoryDraft').mockImplementation(async (...args) => {
        tab1Dispatched.resolve();
        await tab1Gate.promise;
        return await origSave1(...args);
      });

      // Tab 1 writes opSeq=1 with unique opId
      tab1.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'TAB1_VAL', 100), { immediate: true });
      await tab1Dispatched.promise;
      await vi.waitFor(() => {
        expect(sharedOutbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1')?.tabId).toBe(tab1.tabId);
      });

      const opAfterTab1 = sharedOutbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
      expect(opAfterTab1?.opSeq).toBe(1);
      expect(opAfterTab1?.tabId).toBe(tab1.tabId);

      // While Tab 1 is in-flight, Tab 2 (which ALSO loaded lastOpSeq=0 -> allocates opSeq=1!) edits the SAME question
      const tab2Gate = createDeferred<void>();
      const origSave2 = client2.saveTheoryDraft.bind(client2);
      vi.spyOn(client2, 'saveTheoryDraft').mockImplementation(async (...args) => {
        await tab2Gate.promise;
        return await origSave2(...args);
      });

      tab2.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'TAB2_NEWER_VAL', 200), { immediate: true });
      await vi.waitFor(() => {
        const op = sharedOutbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
        expect(op?.tabId).toBe(tab2.tabId);
      });

      const opFromTab2 = sharedOutbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
      // Notice both tabs allocated opSeq=1 locally, ONLY opId + tabId distinguish them!
      expect(opFromTab2?.opSeq).toBe(1);
      expect(opFromTab2?.opId).not.toBe(opAfterTab1?.opId);

      // Now Tab 1's HTTP request finishes and calls deletePendingOp('theoryDraft:...', 1, tab1OpId)
      tab1Gate.resolve();
      await tab1.flushNow();

      // CRITICAL: Tab 2's pending op in shared IndexedDB MUST NOT have been deleted by Tab 1!
      const stillInSharedOutbox = sharedOutbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
      expect(stillInSharedOutbox).toBeDefined();
      expect(stillInSharedOutbox?.opId).toBe(opFromTab2?.opId);
      expect((stillInSharedOutbox?.payload as QuestionDraft).answerInput).toBe('TAB2_NEWER_VAL');

      // Now release Tab 2: because server moved to revision 1, Tab 2 hits 409 REVISION_CONFLICT and preserves TAB2_NEWER_VAL
      tab2Gate.resolve();
      await tab2.flushNow();

      expect(sharedOutbox.pendingOps.size).toBe(0);
      expect(tab2.getSnapshot().syncStatus).toBe('conflict');
      expect(
        (tab2.getSnapshot().conflicts[0].localPayload as QuestionDraft).answerInput,
      ).toBe('TAB2_NEWER_VAL');
    } finally {
      await srv.close();
    }
  });

  it('8.B: Replace import reconciles cleanly when HTTP response is lost after server commit and is idempotent via importToken', async () => {
    const dir = makeTempDir();
    const srv = await createTestServer(dir);
    try {
      const client = new DataServiceClient(srv.baseUrl);
      const mgr = new PersistentStorageManager(client, { clientId: 'replace-reconcile-client' });
      await mgr.initialize();

      // Create backup from state A
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'BACKUP_STATE_A', 100), { immediate: true });
      await mgr.flushNow();
      const backupA = await mgr.exportBackup();

      // Move DB to state B
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'CURRENT_STATE_B', 200), { immediate: true });
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q2', 'EXTRA_TO_BE_WIPED', 210), {
        immediate: true,
      });
      await mgr.flushNow();
      expect(Object.keys(srv.repo.getBootstrap().data.theoryDrafts)).toHaveLength(2);

      // Simulate server committing replace import, then HTTP connection dropping before browser sees response
      const origImport = client.importBackup.bind(client);
      let capturedToken: string | undefined;
      vi.spyOn(client, 'importBackup').mockImplementationOnce(async (payload) => {
        capturedToken = payload.importToken;
        await origImport(payload);
        throw new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Simulated dropped HTTP response');
      });

      const reconciled = await mgr.importBackup(backupA.envelope, 'replace', true);
      expect(reconciled.mode).toBe('replace');
      expect(reconciled.alreadyCommitted).toBe(true);
      expect(mgr.getSnapshot().syncStatus).toBe('saved');
      expect(mgr.getSnapshot().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe(
        'BACKUP_STATE_A',
      );
      expect(mgr.getSnapshot().data.theoryDrafts['ch4-khang-p4-q2']).toBeUndefined();

      // Retrying the exact importToken on server is idempotent and does NOT create a second pre-replace backup
      const backupsBeforeRetry = srv.repo
        .getBootstrap()
        .backupHistory.filter((b) => b.kind === 'pre_replace_import').length;
      const retryResult = await origImport({
        envelope: backupA.envelope,
        mode: 'replace',
        confirmReplace: true,
        importToken: capturedToken,
      });
      expect(retryResult.alreadyCommitted).toBe(true);
      const backupsAfterRetry = srv.repo
        .getBootstrap()
        .backupHistory.filter((b) => b.kind === 'pre_replace_import').length;
      expect(backupsAfterRetry).toBe(backupsBeforeRetry);

      // Stale expectedDatasetEpoch on replace import rejects cleanly with 409 STALE_DATASET_EPOCH
      await expect(
        origImport({
          envelope: backupA.envelope,
          mode: 'replace',
          confirmReplace: true,
          importToken: 'brand-new-token',
          expectedDatasetEpoch: 'stale-epoch-123',
        }),
      ).rejects.toMatchObject({ status: 409, code: 'STALE_DATASET_EPOCH' });
    } finally {
      await srv.close();
    }
  });

  it('8.C: ProcessLock handles SIGKILL recovery, port occupied by external app, and malformed lock fail-closed', async () => {
    const dataDir = makeTempDir('dbstudio-lock-real-');
    const serverEntry = path.resolve(process.cwd(), 'server', 'src', 'index.ts');

    // Start external dummy HTTP server occupying an ephemeral port
    const dummySrv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OTHER_APP');
    });
    await new Promise<void>((resolve) => dummySrv.listen(0, '127.0.0.1', () => resolve()));
    const occupiedPort = (dummySrv.address() as { port: number }).port;

    try {
      // 1. Port occupied by another app -> data service exits non-zero cleanly and releases lock
      const busyRun = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [serverEntry], {
          env: {
            ...process.env,
            DBSTUDIO_DATA_DIR: dataDir,
            DBSTUDIO_DATA_PORT: String(occupiedPort),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr?.on('data', (c) => {
          stderr += String(c);
        });
        child.on('exit', (code) => resolve({ code, stderr }));
      });
      expect(busyRun.code).not.toBe(0);
      expect(busyRun.stderr).toContain(String(occupiedPort));
      expect(fs.existsSync(path.join(dataDir, 'service.lock.json'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => dummySrv.close(() => resolve()));
    }

    // 2. Malformed lock file fails closed without deleting it
    const lockPath = path.join(dataDir, 'service.lock.json');
    fs.writeFileSync(lockPath, '{corrupted_lock');
    const lock = new ProcessLock(lockPath);
    expect(() => lock.acquire({ host: '127.0.0.1', port: 3101, dataDir })).toThrow(/bị hỏng/);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('{corrupted_lock');
    fs.unlinkSync(lockPath);

    // 3. SIGKILL process crash + clean restart
    const crashChild = spawn(process.execPath, [serverEntry], {
      env: {
        ...process.env,
        DBSTUDIO_DATA_DIR: dataDir,
        DBSTUDIO_DATA_PORT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Service start timeout')), 5000);
      crashChild.stdout?.on('data', (c) => {
        if (String(c).includes('Listening on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      crashChild.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Exited prematurely: ${code}`));
      });
    });

    expect(fs.existsSync(lockPath)).toBe(true);
    crashChild.kill('SIGKILL');
    await new Promise<void>((resolve) => crashChild.once('exit', () => resolve()));
    // Stale lock left behind after SIGKILL
    expect(fs.existsSync(lockPath)).toBe(true);

    // Next instance recovers stale lock cleanly and starts serving
    const recoveredChild = spawn(process.execPath, [serverEntry], {
      env: {
        ...process.env,
        DBSTUDIO_DATA_DIR: dataDir,
        DBSTUDIO_DATA_PORT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Recovered service start timeout')), 5000);
        recoveredChild.stdout?.on('data', (c) => {
          if (String(c).includes('Listening on')) {
            clearTimeout(timer);
            resolve();
          }
        });
        recoveredChild.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Recovered exited prematurely: ${code}`));
        });
      });
    } finally {
      recoveredChild.kill('SIGTERM');
      await new Promise<void>((resolve) => recoveredChild.once('exit', () => resolve()));
    }
  });
});

describe('Phase 5.0.2 — GK2 Release Profile & Semver Update Checker', () => {
  it('enforces GK2 Edition profile metadata and hides SQL Lab from release profile', () => {
    expect(APP_VERSION).toBe('0.1.0');
    expect(APP_EDITION_NAME).toBe('DB Studio — GK2 Edition');
    expect(RELEASE_PROFILE.id).toBe('gk2');
    expect(RELEASE_PROFILE.version).toBe('0.1.0');
    expect(RELEASE_PROFILE.sqlLabEnabled).toBe(false);
    expect(RELEASE_PROFILE.finalTheoryEnabled).toBe(false);
  });

  it('parses and compares semantic versions accurately and matches OS/arch assets', () => {
    expect(parseSemver('v0.1.0')).toEqual({ major: 0, minor: 1, patch: 0, prerelease: [] });
    expect(parseSemver('0.2.0-beta.1')?.prerelease).toEqual(['beta', '1']);
    expect(parseSemver('invalid')).toBeNull();

    expect(compareSemver('0.1.0', '0.1.0')).toBe(0);
    expect(compareSemver('0.1.1', '0.1.0')).toBe(1);
    expect(compareSemver('0.2.0-rc.1', '0.2.0')).toBe(-1);
    expect(isNewerVersion('0.1.0', 'v0.1.1')).toBe(true);
    expect(isNewerVersion('0.1.0', 'v0.1.0')).toBe(false);
    expect(isNewerVersion('0.2.0', 'v0.1.9')).toBe(false);

    expect(resolvePlatformTarget('darwin', 'arm64').id).toBe('macos-arm64');
    expect(resolvePlatformTarget('darwin', 'x64').id).toBe('macos-x64');
    expect(resolvePlatformTarget('win32', 'x64').id).toBe('windows-x64');
    expect(resolvePlatformTarget('linux', 'x64').id).toBe('linux-x64');

    expect(shouldRunDailyUpdateCheck(null, 1000)).toBe(true);
    expect(shouldRunDailyUpdateCheck(1000, 1000 + 60_000)).toBe(false);
    expect(shouldRunDailyUpdateCheck(1000, 1000 + 86_400_001)).toBe(true);
  });

  it('ignores draft and prerelease entries and picks matching platform ZIP asset', () => {
    const releases = [
      {
        tag_name: 'v0.3.0-alpha.1',
        name: 'Pre-release',
        prerelease: true,
        draft: false,
        html_url: 'https://github.com/example/db-studio/releases/tag/v0.3.0-alpha.1',
        assets: [],
      },
      {
        tag_name: 'v0.9.0',
        name: 'Draft',
        prerelease: false,
        draft: true,
        html_url: 'https://github.com/example/db-studio/releases/tag/v0.9.0',
        assets: [],
      },
      {
        tag_name: 'v0.2.0',
        name: 'DB Studio v0.2.0',
        body: '- Bổ sung SQL Lab',
        prerelease: false,
        draft: false,
        html_url: 'https://github.com/example/db-studio/releases/tag/v0.2.0',
        published_at: '2026-12-20T00:00:00Z',
        assets: [
          {
            name: 'DB-Studio-v0.2.0-windows-x64.zip',
            browser_download_url:
              'https://github.com/example/db-studio/releases/download/v0.2.0/DB-Studio-v0.2.0-windows-x64.zip',
            size: 32_000_000,
          },
          {
            name: 'DB-Studio-v0.2.0-macos-arm64.zip',
            browser_download_url:
              'https://github.com/example/db-studio/releases/download/v0.2.0/DB-Studio-v0.2.0-macos-arm64.zip',
            size: 35_000_000,
          },
        ],
      },
    ];

    const resMac = evaluateGitHubReleasesPayload(releases, {
      currentVersion: '0.1.0',
      platform: 'darwin',
      arch: 'arm64',
    });
    expect(resMac.status).toBe('update_available');
    expect(resMac.latestVersion).toBe('0.2.0');
    expect(resMac.assetName).toBe('DB-Studio-v0.2.0-macos-arm64.zip');
    expect(resMac.assetDownloadUrl).toContain('macos-arm64.zip');

    // Fallback to release page when OS asset is absent (e.g., linux-x64 not in assets)
    const resLinux = evaluateGitHubReleasesPayload(releases, {
      currentVersion: '0.1.0',
      platform: 'linux',
      arch: 'x64',
    });
    expect(resLinux.status).toBe('update_available');
    expect(resLinux.assetDownloadUrl).toBeNull();
    expect(resLinux.releaseUrl).toBe('https://github.com/example/db-studio/releases/tag/v0.2.0');
  });

  it('handles unconfigured repo, private repo (404/403), offline timeout, invalid JSON, and live Data Service endpoint', async () => {
    const fetchSpy = vi.fn();
    const unconfigured = await checkGitHubUpdates({
      platform: 'darwin',
      arch: 'arm64',
      repoSlug: null,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(unconfigured.status).toBe('repo_not_configured');
    expect(fetchSpy).not.toHaveBeenCalled();

    const priv = await checkGitHubUpdates({
      platform: 'darwin',
      arch: 'arm64',
      repoSlug: 'example/private-repo',
      fetchImpl: (async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch,
    });
    expect(priv.status).toBe('private_or_unauthorized');

    const offline = await checkGitHubUpdates({
      platform: 'darwin',
      arch: 'arm64',
      repoSlug: 'example/public-repo',
      fetchImpl: (async () => {
        throw new Error('ENOTFOUND');
      }) as unknown as typeof fetch,
    });
    expect(offline.status).toBe('offline_or_unreachable');

    const invalid = await checkGitHubUpdates({
      platform: 'darwin',
      arch: 'arm64',
      repoSlug: 'example/public-repo',
      fetchImpl: (async () => new Response('not-json', { status: 200 })) as unknown as typeof fetch,
    });
    expect(invalid.status).toBe('invalid_response');

    // Live Data Service /api/data/v1/updates/check against local mock releases server
    const mockGh = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            tag_name: 'v0.1.2',
            name: 'DB Studio GK2 v0.1.2',
            body: 'Cải thiện tốc độ khởi động.',
            draft: false,
            prerelease: false,
            html_url: 'http://127.0.0.1/releases/v0.1.2',
            assets: [
              {
                name: 'DB-Studio-v0.1.2-macos-arm64.zip',
                browser_download_url: 'http://127.0.0.1/releases/DB-Studio-v0.1.2-macos-arm64.zip',
                size: 123456,
              },
            ],
          },
        ]),
      );
    });
    await new Promise<void>((resolve) => mockGh.listen(0, '127.0.0.1', () => resolve()));
    const mockPort = (mockGh.address() as { port: number }).port;

    const dir = makeTempDir();
    const srv = await createTestServer(dir, {
      DBSTUDIO_UPDATE_API_URL: `http://127.0.0.1:${mockPort}/releases`,
    });
    try {
      const client = new DataServiceClient(srv.baseUrl);
      const res = await client.checkForUpdates();
      expect(res.status).toBe('update_available');
      expect(res.latestVersion).toBe('0.1.2');
      expect(res.currentVersion).toBe('0.1.0');
    } finally {
      await srv.close();
      await new Promise<void>((resolve) => mockGh.close(() => resolve()));
    }
  });
});
