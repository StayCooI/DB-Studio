import {
  db,
  exportLocalBackupPayload,
  hasSubstantialLocalProgress,
  importLocalBackup,
} from '@/storage/db';
import type { BackupTablesPayload, MigrationSummary } from '@/storage/migration';
import type { PersonalDocumentMetadata, PersonalDocumentRecord } from '@/types/spec';

const LS_LAST_MIRROR_SHA = 'dbstudio.lastProgressMirrorSha';
const LS_LAST_MIRROR_AT = 'dbstudio.lastProgressMirrorAt';
const LS_LAST_MIRROR_REVISION = 'dbstudio.lastProgressMirrorRevision';
const LS_UNFLUSHED_DIRTY = 'dbstudio.progressMirrorDirty';

export const KEEPALIVE_SAFE_MAX_BYTES = 56 * 1024;

export function isKeepaliveSafePayloadSize(byteLength: number): boolean {
  return Number.isFinite(byteLength) && byteLength > 0 && byteLength <= KEEPALIVE_SAFE_MAX_BYTES;
}

export interface LocalProgressRuntimeInfo {
  available: boolean;
  version: string | null;
  buildSha: string | null;
  candidateId: string | null;
  target: string | null;
  contentVersion: string | null;
  storageSchemaVersion: number | null;
  instanceToken: string | null;
  localProgressSync: boolean;
  personalDocsSync: boolean;
  previewMode: boolean;
  profileId: string | null;
  webPort: number | null;
}

export interface ProgressSyncStatus {
  mode: 'unavailable' | 'synced' | 'restored' | 'merged' | 'pending' | 'error';
  available: boolean;
  lastSyncedAt: string | null;
  lastRestoredAt: string | null;
  lastSha256: string | null;
  lastBytes: number | null;
  lastRevision: number | null;
  profileId: string | null;
  message: string | null;
}

export interface StartupProgressSyncResult {
  status: ProgressSyncStatus;
  restoredFromDisk: boolean;
  restorationAction: 'none' | 'restored' | 'merged';
  recordsImported: number;
  migrationSummary: MigrationSummary | null;
  sourceOrigin: string | null;
}

let cachedRuntime: LocalProgressRuntimeInfo | null = null;
let lastMirroredTablesDigest: string | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let activeFlush: Promise<boolean> | null = null;
let pendingResyncAfterFlush = false;
let pendingForceFlush = false;
let pendingAllowEmptyFlush = false;
let lastFlushFetchImpl: typeof fetch | undefined;
let knownDiskRevision: number | null = null;
let knownProfileId: string | null = null;
let syncBroadcastChannel: BroadcastChannel | null = null;

let currentStatus: ProgressSyncStatus = {
  mode: 'unavailable',
  available: false,
  lastSyncedAt: null,
  lastRestoredAt: null,
  lastSha256: null,
  lastBytes: null,
  lastRevision: null,
  profileId: null,
  message: null,
};

const statusListeners = new Set<(status: ProgressSyncStatus) => void>();

function updateStatus(next: ProgressSyncStatus): ProgressSyncStatus {
  currentStatus = next;
  for (const listener of statusListeners) {
    listener(next);
  }
  return next;
}

export function getLastProgressSyncStatus(): ProgressSyncStatus {
  return currentStatus;
}

export function getCachedLocalProgressRuntime(): LocalProgressRuntimeInfo | null {
  return cachedRuntime;
}

export function getKnownDiskRevision(): number | null {
  return knownDiskRevision;
}

export function subscribeProgressSyncStatus(listener: (status: ProgressSyncStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function readLsItem(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeLsItem(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore localStorage restrictions
  }
}

function ensureSyncChannel(): void {
  if (syncBroadcastChannel || typeof BroadcastChannel !== 'function') return;
  try {
    syncBroadcastChannel = new BroadcastChannel('dbstudio-progress-sync');
    syncBroadcastChannel.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; revision?: number; sha256?: string; profileId?: string } | null;
      if (msg?.type === 'revision_committed' && typeof msg.revision === 'number') {
        if (knownDiskRevision === null || msg.revision > knownDiskRevision) {
          knownDiskRevision = msg.revision;
          lastMirroredTablesDigest = null;
        }
        if (msg.profileId) {
          knownProfileId = msg.profileId;
        }
      }
    };
  } catch {
    syncBroadcastChannel = null;
  }
}

function broadcastRevisionCommitted(revision: number | null, sha256: string | null, profileId: string | null): void {
  if (revision === null) return;
  try {
    ensureSyncChannel();
    syncBroadcastChannel?.postMessage({
      type: 'revision_committed',
      revision,
      sha256,
      profileId,
    });
  } catch {
    // Ignore broadcast errors
  }
}

export function resetProgressSyncStateForTest(): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (syncBroadcastChannel) {
    try {
      syncBroadcastChannel.close();
    } catch {
      // ignore
    }
    syncBroadcastChannel = null;
  }
  cachedRuntime = null;
  lastMirroredTablesDigest = null;
  activeFlush = null;
  pendingResyncAfterFlush = false;
  pendingForceFlush = false;
  pendingAllowEmptyFlush = false;
  lastFlushFetchImpl = undefined;
  knownDiskRevision = null;
  knownProfileId = null;
  currentStatus = {
    mode: 'unavailable',
    available: false,
    lastSyncedAt: null,
    lastRestoredAt: null,
    lastSha256: null,
    lastBytes: null,
    lastRevision: null,
    profileId: null,
    message: null,
  };
}

function countTablesRecords(tables: BackupTablesPayload | undefined): number {
  if (!tables || typeof tables !== 'object') return 0;
  let total = 0;
  for (const [name, rows] of Object.entries(tables)) {
    if (name === 'preferences' || !Array.isArray(rows)) continue;
    total += rows.length;
  }
  return total;
}

async function computeBlobSha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', buf);
    const bytes = new Uint8Array(hashBuffer);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return '';
}

export async function detectLocalProgressRuntime(
  fetchImpl: typeof fetch | undefined = globalThis.fetch,
): Promise<LocalProgressRuntimeInfo> {
  const unavailableInfo: LocalProgressRuntimeInfo = {
    available: false,
    version: null,
    buildSha: null,
    candidateId: null,
    target: null,
    contentVersion: null,
    storageSchemaVersion: null,
    instanceToken: null,
    localProgressSync: false,
    personalDocsSync: false,
    previewMode: false,
    profileId: null,
    webPort: null,
  };
  if (typeof fetchImpl !== 'function') {
    cachedRuntime = unavailableInfo;
    return cachedRuntime;
  }

  try {
    const response = await fetchImpl('/__dbstudio_runtime.json', {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      throw new Error('Non-JSON runtime manifest');
    }
    const info = (await response.json()) as Record<string, unknown>;
    const instanceToken = typeof info.instanceToken === 'string' && info.instanceToken.length > 0
      ? info.instanceToken
      : null;
    const localProgressSync = info.localProgressSync === true && Boolean(instanceToken);
    const personalDocsSync = info.personalDocsSync === true && Boolean(instanceToken);
    cachedRuntime = {
      available: info.app === 'db-studio' && localProgressSync,
      version: typeof info.version === 'string' ? info.version : null,
      buildSha: typeof info.buildSha === 'string' ? info.buildSha : null,
      candidateId: typeof info.candidateId === 'string' ? info.candidateId : null,
      target: typeof info.target === 'string' ? info.target : null,
      contentVersion: typeof info.contentVersion === 'string' ? info.contentVersion : null,
      storageSchemaVersion: typeof info.storageSchemaVersion === 'number' ? info.storageSchemaVersion : null,
      instanceToken,
      localProgressSync,
      personalDocsSync,
      previewMode: info.previewMode === true,
      profileId: typeof info.profileId === 'string' ? info.profileId : null,
      webPort: typeof info.webPort === 'number' ? info.webPort : null,
    };
    if (cachedRuntime.profileId) {
      knownProfileId = cachedRuntime.profileId;
    }
    return cachedRuntime;
  } catch {
    cachedRuntime = unavailableInfo;
    return cachedRuntime;
  }
}

export async function syncPersonalDocBlobToDisk(
  sha256: string,
  blob: Blob,
  options: { fetchImpl?: typeof fetch; runtime?: LocalProgressRuntimeInfo | null } = {},
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return false;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return false;
  const runtime = options.runtime ?? cachedRuntime ?? (await detectLocalProgressRuntime(fetchImpl));
  if (!runtime.personalDocsSync || !runtime.instanceToken) return false;

  try {
    const headRes = await fetchImpl(`/api/local/personal-docs/blobs/${sha256}`, {
      method: 'HEAD',
      headers: { 'X-DBStudio-Instance-Token': runtime.instanceToken },
    });
    if (headRes.ok) return true;

    const putRes = await fetchImpl(`/api/local/personal-docs/blobs/${sha256}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-DBStudio-Instance-Token': runtime.instanceToken,
      },
      body: blob,
    });
    return putRes.ok;
  } catch {
    return false;
  }
}

export function inferPersonalDocMimeTypeFromBytes(
  bytes: ArrayBuffer | Uint8Array,
  fallbackMimeType = 'application/octet-stream',
  fileNameHint = '',
): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (
    view.length >= 5 &&
    view[0] === 0x25 &&
    view[1] === 0x50 &&
    view[2] === 0x44 &&
    view[3] === 0x46 &&
    view[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  if (
    view.length >= 8 &&
    view[0] === 0x89 &&
    view[1] === 0x50 &&
    view[2] === 0x4e &&
    view[3] === 0x47
  ) {
    return 'image/png';
  }
  if (view.length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) {
    return 'image/jpeg';
  }
  if (fallbackMimeType && fallbackMimeType !== 'application/octet-stream') {
    return fallbackMimeType;
  }
  if (/\.pdf$/i.test(fileNameHint)) return 'application/pdf';
  return fallbackMimeType || 'application/octet-stream';
}

export async function buildPersonalDocInlineViewUrl(
  sha256: string,
  fileName?: string,
  options: { fetchImpl?: typeof fetch; runtime?: LocalProgressRuntimeInfo | null } = {},
): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const runtime = options.runtime ?? cachedRuntime ?? (await detectLocalProgressRuntime(fetchImpl));
  if (!runtime.personalDocsSync || !runtime.instanceToken) return null;
  const params = new URLSearchParams({ token: runtime.instanceToken });
  let safeSegment = '';
  if (fileName) {
    params.set('name', fileName);
    safeSegment = `/${encodeURIComponent(fileName.replace(/[/\\]+/g, '_'))}`;
  }
  return `/api/local/personal-docs/view/${sha256}${safeSegment}?${params.toString()}`;
}

export async function fetchPersonalDocBlobFromDisk(
  sha256: string,
  mimeType = 'application/octet-stream',
  options: { fetchImpl?: typeof fetch; runtime?: LocalProgressRuntimeInfo | null; fileNameHint?: string } = {},
): Promise<Blob | null> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const runtime = options.runtime ?? cachedRuntime ?? (await detectLocalProgressRuntime(fetchImpl));
  if (!runtime.personalDocsSync || !runtime.instanceToken) return null;

  try {
    const res = await fetchImpl(`/api/local/personal-docs/blobs/${sha256}`, {
      method: 'GET',
      cache: 'no-store',
      headers: { 'X-DBStudio-Instance-Token': runtime.instanceToken },
    });
    if (!res.ok) return null;
    const rawBlob = await res.blob();
    const rawBuffer = await rawBlob.arrayBuffer();
    const resolvedMime = inferPersonalDocMimeTypeFromBytes(
      rawBuffer,
      mimeType,
      options.fileNameHint,
    );
    const typedBlob = new Blob([rawBuffer], { type: resolvedMime });
    const actualSha = await computeBlobSha256Hex(typedBlob);
    if (actualSha && actualSha !== sha256) {
      return null;
    }
    return typedBlob;
  } catch {
    return null;
  }
}

async function hydrateMissingPersonalDocsFromDisk(
  metaList: PersonalDocumentMetadata[],
  fetchImpl: typeof fetch,
  runtime: LocalProgressRuntimeInfo,
): Promise<number> {
  if (!runtime.personalDocsSync || metaList.length === 0) return 0;
  let hydrated = 0;
  for (const meta of metaList) {
    if (!meta || typeof meta.deletedAt === 'number' || !/^[0-9a-f]{64}$/.test(meta.sha256)) {
      continue;
    }
    try {
      const existing = await db.personalDocuments.get(meta.docId);
      if (existing && existing.blob && existing.blob.size > 0) {
        continue;
      }
      const blob = await fetchPersonalDocBlobFromDisk(meta.sha256, meta.mimeType, { fetchImpl, runtime });
      if (!blob) continue;
      const record: PersonalDocumentRecord = {
        docId: meta.docId,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        sizeBytes: meta.sizeBytes || blob.size,
        sha256: meta.sha256,
        blob,
        linkedMaterialId: meta.linkedMaterialId,
        suggestedMaterialId: meta.suggestedMaterialId ?? null,
        matchConfidence: meta.matchConfidence,
        importedAt: meta.importedAt,
        updatedAt: meta.updatedAt,
      };
      await db.personalDocuments.put(record);
      hydrated += 1;
    } catch {
      // Ignore single-doc hydration errors without crashing startup
    }
  }
  return hydrated;
}

async function backfillLocalPersonalDocsToDisk(
  fetchImpl: typeof fetch,
  runtime: LocalProgressRuntimeInfo,
): Promise<void> {
  if (!runtime.personalDocsSync) return;
  try {
    const localDocs = await db.personalDocuments.toArray();
    for (const doc of localDocs) {
      if (doc.blob && doc.blob.size > 0 && /^[0-9a-f]{64}$/.test(doc.sha256)) {
        await syncPersonalDocBlobToDisk(doc.sha256, doc.blob, { fetchImpl, runtime });
      }
    }
  } catch {
    // Ignore errors when personalDocuments unavailable
  }
}

export async function syncProgressOnStartup(
  options: { fetchImpl?: typeof fetch } = {},
): Promise<StartupProgressSyncResult> {
  ensureSyncChannel();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const runtime = await detectLocalProgressRuntime(fetchImpl);
  if (!runtime.available || !runtime.instanceToken || typeof fetchImpl !== 'function') {
    const status = updateStatus({
      mode: 'unavailable',
      available: false,
      lastSyncedAt: null,
      lastRestoredAt: null,
      lastSha256: null,
      lastBytes: null,
      lastRevision: null,
      profileId: null,
      message: 'Đang chạy ở chế độ trình duyệt / dev (chỉ lưu IndexedDB theo cổng hiện tại).',
    });
    return {
      status,
      restoredFromDisk: false,
      restorationAction: 'none',
      recordsImported: 0,
      migrationSummary: null,
      sourceOrigin: null,
    };
  }

  try {
    const response = await fetchImpl('/api/local/progress', {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'X-DBStudio-Instance-Token': runtime.instanceToken,
      },
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const errJson = (await response.json()) as { error?: string };
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore parse error
      }
      throw new Error(detail);
    }
    const data = (await response.json()) as {
      ok?: boolean;
      exists?: boolean;
      profileId?: string | null;
      revision?: number;
      sha256?: string | null;
      bytes?: number;
      updatedAt?: string | null;
      payload?: Record<string, unknown> | null;
    };

    knownDiskRevision = typeof data.revision === 'number' ? data.revision : (data.exists ? 1 : 0);
    if (data.profileId) {
      knownProfileId = data.profileId;
    }

    const localHasProgress = await hasSubstantialLocalProgress();
    const currentOrigin = typeof window !== 'undefined' ? window.location?.origin ?? null : null;
    const lastSyncedSha = readLsItem(LS_LAST_MIRROR_SHA);
    const lastSyncedAtMs = Number(readLsItem(LS_LAST_MIRROR_AT) ?? 0);
    const localDirty = readLsItem(LS_UNFLUSHED_DIRTY) === '1';

    if (data.exists && data.payload && typeof data.payload === 'object') {
      const diskPayload = data.payload;
      const diskTables = diskPayload.tables as BackupTablesPayload | undefined;
      const diskRecords = countTablesRecords(diskTables);
      const diskOrigin = typeof diskPayload.exportedFromOrigin === 'string'
        ? diskPayload.exportedFromOrigin
        : null;
      const diskExportedMs = typeof diskPayload.exportedAt === 'string'
        ? Date.parse(diskPayload.exportedAt) || 0
        : 0;
      const diskSha = data.sha256 ?? null;
      const hasAnyRestorableData =
        diskRecords > 0 ||
        (Array.isArray(diskTables?.preferences) && diskTables.preferences.length > 0) ||
        (Array.isArray(diskTables?.personalDocumentsMeta) && diskTables.personalDocumentsMeta.length > 0);

      if (!localHasProgress && hasAnyRestorableData) {
        const result = await importLocalBackup(JSON.stringify(diskPayload), {
          mode: 'merge',
          silentMutation: true,
        });
        await hydrateMissingPersonalDocsFromDisk(result.personalDocumentsMeta, fetchImpl, runtime);
        if (diskSha) writeLsItem(LS_LAST_MIRROR_SHA, diskSha);
        writeLsItem(LS_LAST_MIRROR_AT, String(Date.now()));
        if (knownDiskRevision !== null) writeLsItem(LS_LAST_MIRROR_REVISION, String(knownDiskRevision));
        writeLsItem(LS_UNFLUSHED_DIRTY, '0');
        const status = updateStatus({
          mode: 'restored',
          available: true,
          lastSyncedAt: data.updatedAt ?? new Date().toISOString(),
          lastRestoredAt: new Date().toISOString(),
          lastSha256: diskSha,
          lastBytes: data.bytes ?? null,
          lastRevision: knownDiskRevision,
          profileId: knownProfileId,
          message: `Đã tự động khôi phục ${result.recordsImported} bản ghi học tập từ thư mục người dùng cục bộ.`,
        });
        return {
          status,
          restoredFromDisk: true,
          restorationAction: 'restored',
          recordsImported: result.recordsImported,
          migrationSummary: result.migrationSummary,
          sourceOrigin: diskOrigin,
        };
      }

      const cameFromDifferentOrigin = Boolean(diskOrigin && currentOrigin && diskOrigin !== currentOrigin);
      const diskIsNewerOrUnseen = Boolean(
        diskSha &&
        diskSha !== lastSyncedSha &&
        (cameFromDifferentOrigin || diskExportedMs > lastSyncedAtMs),
      );

      if (localHasProgress && (diskIsNewerOrUnseen || localDirty) && hasAnyRestorableData) {
        const result = await importLocalBackup(JSON.stringify(diskPayload), {
          mode: 'merge',
          silentMutation: true,
        });
        await hydrateMissingPersonalDocsFromDisk(result.personalDocumentsMeta, fetchImpl, runtime);
        await backfillLocalPersonalDocsToDisk(fetchImpl, runtime);
        const flushed = await flushProgressMirrorNow({ fetchImpl, force: true });
        if (!flushed) {
          return {
            status: currentStatus,
            restoredFromDisk: false,
            restorationAction: 'none',
            recordsImported: 0,
            migrationSummary: result.migrationSummary,
            sourceOrigin: diskOrigin,
          };
        }

        if (diskSha) writeLsItem(LS_LAST_MIRROR_SHA, diskSha);
        writeLsItem(LS_LAST_MIRROR_AT, String(Date.now()));
        const status = updateStatus({
          mode: 'merged',
          available: true,
          lastSyncedAt: new Date().toISOString(),
          lastRestoredAt: new Date().toISOString(),
          lastSha256: currentStatus.lastSha256 ?? diskSha,
          lastBytes: currentStatus.lastBytes ?? data.bytes ?? null,
          lastRevision: knownDiskRevision,
          profileId: knownProfileId,
          message: `Đã gộp tiến trình mới nhất từ bản lưu trên ổ đĩa (${result.recordsImported} bản ghi đối chiếu).`,
        });
        return {
          status,
          restoredFromDisk: true,
          restorationAction: 'merged',
          recordsImported: result.recordsImported,
          migrationSummary: result.migrationSummary,
          sourceOrigin: diskOrigin,
        };
      }

      await backfillLocalPersonalDocsToDisk(fetchImpl, runtime);
      if (diskSha) writeLsItem(LS_LAST_MIRROR_SHA, diskSha);
      if (knownDiskRevision !== null) writeLsItem(LS_LAST_MIRROR_REVISION, String(knownDiskRevision));
      const status = updateStatus({
        mode: 'synced',
        available: true,
        lastSyncedAt: data.updatedAt ?? null,
        lastRestoredAt: null,
        lastSha256: diskSha,
        lastBytes: data.bytes ?? null,
        lastRevision: knownDiskRevision,
        profileId: knownProfileId,
        message: 'Đã bật tự động đồng bộ tiến trình ra thư mục người dùng cục bộ.',
      });
      return {
        status,
        restoredFromDisk: false,
        restorationAction: 'none',
        recordsImported: 0,
        migrationSummary: null,
        sourceOrigin: diskOrigin,
      };
    }

    if (localHasProgress) {
      await backfillLocalPersonalDocsToDisk(fetchImpl, runtime);
      await flushProgressMirrorNow({ fetchImpl, force: true });
      return {
        status: currentStatus,
        restoredFromDisk: false,
        restorationAction: 'none',
        recordsImported: 0,
        migrationSummary: null,
        sourceOrigin: currentOrigin,
      };
    }

    const status = updateStatus({
      mode: 'synced',
      available: true,
      lastSyncedAt: null,
      lastRestoredAt: null,
      lastSha256: null,
      lastBytes: 0,
      lastRevision: knownDiskRevision,
      profileId: knownProfileId,
      message: 'Sẵn sàng tự động đồng bộ tiến trình ra thư mục người dùng cục bộ.',
    });
    return {
      status,
      restoredFromDisk: false,
      restorationAction: 'none',
      recordsImported: 0,
      migrationSummary: null,
      sourceOrigin: null,
    };
  } catch (err) {
    const status = updateStatus({
      mode: 'error',
      available: true,
      lastSyncedAt: currentStatus.lastSyncedAt,
      lastRestoredAt: currentStatus.lastRestoredAt,
      lastSha256: currentStatus.lastSha256,
      lastBytes: currentStatus.lastBytes,
      lastRevision: knownDiskRevision,
      profileId: knownProfileId,
      message: err instanceof Error ? `Không thể đồng bộ ổ đĩa: ${err.message}` : 'Không thể đồng bộ ổ đĩa.',
    });
    return {
      status,
      restoredFromDisk: false,
      restorationAction: 'none',
      recordsImported: 0,
      migrationSummary: null,
      sourceOrigin: null,
    };
  }
}

async function performSingleFlushPass(options: {
  fetchImpl: typeof fetch;
  force?: boolean;
  keepalive?: boolean;
  allowEmptyOverwrite?: boolean;
}): Promise<boolean> {
  const { fetchImpl } = options;
  const runtime = cachedRuntime ?? (await detectLocalProgressRuntime(fetchImpl));
  if (!runtime.available || !runtime.instanceToken || typeof fetchImpl !== 'function') {
    return false;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const payload = await exportLocalBackupPayload();
    const tablesJson = JSON.stringify(payload.tables);
    const localDirty = readLsItem(LS_UNFLUSHED_DIRTY) === '1';
    if (!options.force && !localDirty && lastMirroredTablesDigest === tablesJson) {
      return true;
    }

    const serialized = JSON.stringify(payload, null, 2);
    const byteSize = typeof Blob !== 'undefined' ? new Blob([serialized]).size : serialized.length;
    const useKeepalive = options.keepalive === true && isKeepaliveSafePayloadSize(byteSize);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-DBStudio-Instance-Token': runtime.instanceToken,
    };
    if (knownDiskRevision !== null) {
      headers['X-DBStudio-Expected-Revision'] = String(knownDiskRevision);
    }
    if (options.allowEmptyOverwrite) {
      headers['X-DBStudio-Allow-Empty'] = '1';
    }

    const response = await fetchImpl('/api/local/progress', {
      method: 'PUT',
      ...(useKeepalive ? { keepalive: true } : {}),
      headers,
      body: serialized,
    });

    if (response.status === 409) {
      const conflictBody = (await response.json()) as {
        code?: string;
        error?: string;
        currentRevision?: number;
        currentPayload?: Record<string, unknown> | null;
      };
      if (
        conflictBody?.code === 'ERR_STALE_REVISION' &&
        conflictBody.currentPayload &&
        typeof conflictBody.currentPayload === 'object'
      ) {
        const merged = await importLocalBackup(JSON.stringify(conflictBody.currentPayload), {
          mode: 'merge',
          silentMutation: true,
        });
        await hydrateMissingPersonalDocsFromDisk(merged.personalDocumentsMeta, fetchImpl, runtime);
        if (typeof conflictBody.currentRevision === 'number') {
          knownDiskRevision = conflictBody.currentRevision;
        }
        options.force = true;
        continue;
      }
      throw new Error(conflictBody?.error || 'Xung đột phiên bản khi ghi tiến trình (HTTP 409)');
    }

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const errJson = (await response.json()) as { error?: string };
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore parse failure
      }
      throw new Error(detail);
    }

    const resJson = (await response.json()) as {
      sha256?: string | null;
      bytes?: number | null;
      revision?: number | null;
      profileId?: string | null;
    };

    lastMirroredTablesDigest = tablesJson;
    if (typeof resJson.revision === 'number') {
      knownDiskRevision = resJson.revision;
      writeLsItem(LS_LAST_MIRROR_REVISION, String(resJson.revision));
    }
    if (resJson.profileId) {
      knownProfileId = resJson.profileId;
    }
    if (resJson.sha256) {
      writeLsItem(LS_LAST_MIRROR_SHA, resJson.sha256);
    }
    writeLsItem(LS_LAST_MIRROR_AT, String(Date.now()));
    writeLsItem(LS_UNFLUSHED_DIRTY, '0');
    broadcastRevisionCommitted(knownDiskRevision, resJson.sha256 ?? null, knownProfileId);

    updateStatus({
      mode: 'synced',
      available: true,
      lastSyncedAt: payload.exportedAt,
      lastRestoredAt: currentStatus.lastRestoredAt,
      lastSha256: resJson.sha256 ?? currentStatus.lastSha256,
      lastBytes: resJson.bytes ?? byteSize,
      lastRevision: knownDiskRevision,
      profileId: knownProfileId,
      message: 'Đã đồng bộ tiến trình mới nhất ra ổ đĩa cục bộ.',
    });
    return true;
  }

  throw new Error('Không thể giải quyết xung đột phiên bản sau 3 lần thử.');
}

export async function flushProgressMirrorNow(
  options: {
    fetchImpl?: typeof fetch;
    force?: boolean;
    keepalive?: boolean;
    allowEmptyOverwrite?: boolean;
  } = {},
): Promise<boolean> {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  const fetchImpl = options.fetchImpl ?? lastFlushFetchImpl ?? globalThis.fetch;
  lastFlushFetchImpl = fetchImpl;

  if (activeFlush) {
    pendingResyncAfterFlush = true;
    pendingForceFlush = pendingForceFlush || Boolean(options.force);
    pendingAllowEmptyFlush = pendingAllowEmptyFlush || Boolean(options.allowEmptyOverwrite);
    return activeFlush;
  }

  activeFlush = (async () => {
    let passForce = Boolean(options.force);
    let passKeepalive = Boolean(options.keepalive);
    let passAllowEmpty = Boolean(options.allowEmptyOverwrite);
    let overallOk = true;

    try {
      while (true) {
        pendingResyncAfterFlush = false;
        const ok = await performSingleFlushPass({
          fetchImpl: lastFlushFetchImpl ?? fetchImpl,
          force: passForce,
          keepalive: passKeepalive,
          allowEmptyOverwrite: passAllowEmpty,
        });
        overallOk = ok;
        if (!pendingResyncAfterFlush) {
          break;
        }
        passForce = pendingForceFlush || true;
        passAllowEmpty = pendingAllowEmptyFlush;
        passKeepalive = false;
        pendingForceFlush = false;
        pendingAllowEmptyFlush = false;
      }
      return overallOk;
    } catch (err) {
      updateStatus({
        mode: 'error',
        available: true,
        lastSyncedAt: currentStatus.lastSyncedAt,
        lastRestoredAt: currentStatus.lastRestoredAt,
        lastSha256: currentStatus.lastSha256,
        lastBytes: currentStatus.lastBytes,
        lastRevision: knownDiskRevision,
        profileId: knownProfileId,
        message: err instanceof Error ? `Đồng bộ ổ đĩa tạm lỗi: ${err.message}` : 'Đồng bộ ổ đĩa tạm lỗi.',
      });
      return false;
    } finally {
      activeFlush = null;
      pendingResyncAfterFlush = false;
      pendingForceFlush = false;
      pendingAllowEmptyFlush = false;
    }
  })();

  return activeFlush;
}

export function scheduleProgressMirror(delayMs = 1200): void {
  writeLsItem(LS_UNFLUSHED_DIRTY, '1');
  if (cachedRuntime && !cachedRuntime.available) {
    return;
  }
  if (activeFlush) {
    pendingResyncAfterFlush = true;
    pendingForceFlush = true;
    return;
  }
  if (pendingTimer) {
    clearTimeout(pendingTimer);
  }
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    void flushProgressMirrorNow();
  }, delayMs);
}
