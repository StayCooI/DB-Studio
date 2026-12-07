import { liveQuery } from 'dexie';
import { SOURCE_CATALOG_BY_ID, SOURCE_CATALOG_ENTRIES, type SourceCatalogEntry } from '@/data/sourceCatalog';
import { getOriginalExamAnswerWarning, isOriginalExamDocument } from '@/lib/sourceProvenance';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { getSqlMockExamAssistance } from '@/features/sql-mock-exam/sqlMockExam';
import { db, notifyLocalDbMutation, type DbStudioDatabase } from '@/storage/db';
import { syncPersonalDocBlobToDisk } from '@/storage/progressSync';
import type { PersonalDocTombstone, PersonalDocumentRecord } from '@/types/spec';

export interface ImportDocumentsSummary {
  imported: number;
  autoLinked: number;
  needsConfirmation: number;
  unlinked: number;
  skipped: number;
  errors: string[];
  records: PersonalDocumentRecord[];
}

export function normalizeFileName(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}

export function inferMimeType(fileName: string, providedType?: string): string {
  if (providedType && providedType !== 'application/octet-stream') return providedType;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.sql')) return 'text/sql';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return providedType || 'application/octet-stream';
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', buf);
    const bytes = new Uint8Array(hashBuffer);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Minimal deterministic fallback if crypto.subtle is missing in an exotic test env
  const bytes = new Uint8Array(buf);
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function matchCatalogEntryByHashOrName(
  sha256: string,
  fileName: string,
): {
  exactMatch: SourceCatalogEntry | null;
  nameMismatchCandidate: SourceCatalogEntry | null;
} {
  const prefix = sha256.slice(0, 12).toLowerCase();
  const exactByHash = SOURCE_CATALOG_ENTRIES.find(
    (entry) => entry.expectedSha256Prefix && entry.expectedSha256Prefix.toLowerCase() === prefix,
  );
  if (exactByHash) {
    return { exactMatch: exactByHash, nameMismatchCandidate: null };
  }

  const normName = normalizeFileName(fileName);
  const nameMatch = SOURCE_CATALOG_ENTRIES.find(
    (entry) => normalizeFileName(entry.localFileName) === normName,
  );
  if (nameMatch) {
    return { exactMatch: null, nameMismatchCandidate: nameMatch };
  }

  return { exactMatch: null, nameMismatchCandidate: null };
}

export async function importPersonalDocumentFiles(
  files: FileList | File[],
  options?: {
    targetMaterialId?: string;
    storage?: DbStudioDatabase;
  },
): Promise<ImportDocumentsSummary> {
  const storage = options?.storage ?? db;
  const list = Array.from(files);
  const summary: ImportDocumentsSummary = {
    imported: 0,
    autoLinked: 0,
    needsConfirmation: 0,
    unlinked: 0,
    skipped: 0,
    errors: [],
    records: [],
  };

  for (const file of list) {
    const fileName = file.name.normalize('NFC');
    if (
      fileName === '.DS_Store' ||
      fileName.startsWith('._') ||
      file.size === 0
    ) {
      summary.skipped += 1;
      continue;
    }

    try {
      const sha256 = await computeBlobSha256(file);
      const mimeType = inferMimeType(fileName, file.type);
      const now = Date.now();

      let linkedMaterialId: string | null = null;
      let suggestedMaterialId: string | null = null;
      let matchConfidence: PersonalDocumentRecord['matchConfidence'] = 'unlinked';

      if (options?.targetMaterialId && SOURCE_CATALOG_BY_ID[options.targetMaterialId]) {
        const targetEntry = SOURCE_CATALOG_BY_ID[options.targetMaterialId];
        const prefix = sha256.slice(0, 12).toLowerCase();
        if (
          targetEntry.expectedSha256Prefix &&
          targetEntry.expectedSha256Prefix.toLowerCase() !== prefix
        ) {
          suggestedMaterialId = targetEntry.materialId;
          matchConfidence = 'hash_mismatch_pending';
        } else {
          linkedMaterialId = targetEntry.materialId;
          matchConfidence = targetEntry.expectedSha256Prefix ? 'exact_hash' : 'manual';
        }
      } else {
        const { exactMatch, nameMismatchCandidate } = matchCatalogEntryByHashOrName(
          sha256,
          fileName,
        );
        if (exactMatch) {
          linkedMaterialId = exactMatch.materialId;
          matchConfidence = 'exact_hash';
        } else if (nameMismatchCandidate) {
          suggestedMaterialId = nameMismatchCandidate.materialId;
          matchConfidence = 'hash_mismatch_pending';
        }
      }

      const existingSameHash = await storage.personalDocuments
        .where('sha256')
        .equals(sha256)
        .first();
      const docId =
        existingSameHash?.docId ??
        `doc-${sha256.slice(0, 12)}-${now}-${Math.random().toString(36).slice(2, 6)}`;

      const record: PersonalDocumentRecord = {
        docId,
        fileName,
        mimeType,
        sizeBytes: file.size,
        sha256,
        blob: file,
        linkedMaterialId,
        suggestedMaterialId,
        matchConfidence,
        importedAt: existingSameHash?.importedAt ?? now,
        updatedAt: now,
      };

      await storage.transaction('rw', storage.personalDocuments, async () => {
        if (linkedMaterialId) {
          const prevLinked = await storage.personalDocuments
            .where('linkedMaterialId')
            .equals(linkedMaterialId)
            .toArray();
          for (const prev of prevLinked) {
            if (prev.docId !== docId) {
              await storage.personalDocuments.put({
                ...prev,
                linkedMaterialId: null,
                matchConfidence: 'unlinked',
                updatedAt: now,
              });
            }
          }
        }
        await storage.personalDocuments.put(record);
      });

      if (storage === db) {
        // Remove any prior deletion tombstone if user intentionally re-imports the doc
        const tombPref = await storage.preferences.get('personalDocTombstones');
        if (Array.isArray(tombPref?.value)) {
          const nextTombs = (tombPref.value as PersonalDocTombstone[]).filter(
            (t) => t.docId !== docId,
          );
          await storage.preferences.put({
            key: 'personalDocTombstones',
            value: nextTombs,
            updatedAt: Date.now(),
          });
        }
        notifyLocalDbMutation();
        void syncPersonalDocBlobToDisk(sha256, file);
      }

      summary.imported += 1;
      if (linkedMaterialId) summary.autoLinked += 1;
      else if (matchConfidence === 'hash_mismatch_pending') summary.needsConfirmation += 1;
      else summary.unlinked += 1;
      summary.records.push(record);
    } catch (err) {
      const msg =
        err instanceof Error && /quota/i.test(err.name + err.message)
          ? `Không đủ dung lượng trình duyệt để lưu "${fileName}".`
          : `Không thể nhập tệp "${fileName}": ${err instanceof Error ? err.message : 'Lỗi không xác định'}`;
      summary.errors.push(msg);
    }
  }

  return summary;
}

export async function linkPersonalDocument(
  docId: string,
  materialId: string | null,
  confidence: PersonalDocumentRecord['matchConfidence'] = 'manual',
  storage: DbStudioDatabase = db,
): Promise<PersonalDocumentRecord | undefined> {
  const updated = await storage.transaction('rw', storage.personalDocuments, async () => {
    const rec = await storage.personalDocuments.get(docId);
    if (!rec) return undefined;
    const now = Date.now();
    if (materialId) {
      const existingLinks = await storage.personalDocuments
        .where('linkedMaterialId')
        .equals(materialId)
        .toArray();
      for (const prev of existingLinks) {
        if (prev.docId !== docId) {
          await storage.personalDocuments.put({
            ...prev,
            linkedMaterialId: null,
            matchConfidence: 'unlinked',
            updatedAt: now,
          });
        }
      }
    }
    const next: PersonalDocumentRecord = {
      ...rec,
      linkedMaterialId: materialId,
      suggestedMaterialId: materialId ? null : rec.suggestedMaterialId,
      matchConfidence: materialId ? confidence : 'unlinked',
      updatedAt: now,
    };
    await storage.personalDocuments.put(next);
    return next;
  });
  if (updated && storage === db) {
    notifyLocalDbMutation();
  }
  return updated;
}

export async function deletePersonalDocument(
  docId: string,
  storage: DbStudioDatabase = db,
): Promise<void> {
  const existing = await storage.personalDocuments.get(docId);
  await storage.personalDocuments.delete(docId);
  if (storage === db) {
    const now = Date.now();
    const tombPref = await storage.preferences.get('personalDocTombstones');
    const prevTombs = Array.isArray(tombPref?.value)
      ? (tombPref.value as PersonalDocTombstone[])
      : [];
    const filtered = prevTombs.filter((t) => t?.docId && t.docId !== docId);
    filtered.push({
      docId,
      sha256: existing?.sha256 ?? '',
      deletedAt: now,
    });
    await storage.preferences.put({
      key: 'personalDocTombstones',
      value: filtered,
      updatedAt: now,
    });
    notifyLocalDbMutation();
  }
}

export async function listPersonalDocuments(
  storage: DbStudioDatabase = db,
): Promise<PersonalDocumentRecord[]> {
  try {
    return await storage.personalDocuments.orderBy('importedAt').reverse().toArray();
  } catch {
    return [];
  }
}

export async function getPersonalDocumentByMaterialId(
  materialId: string,
  storage: DbStudioDatabase = db,
): Promise<PersonalDocumentRecord | undefined> {
  try {
    return await storage.personalDocuments
      .where('linkedMaterialId')
      .equals(materialId)
      .first();
  } catch {
    return undefined;
  }
}

export function observePersonalDocuments(
  onChange: (docs: PersonalDocumentRecord[]) => void,
  storage: DbStudioDatabase = db,
) {
  const sub = liveQuery(() => storage.personalDocuments.toArray()).subscribe({
    next: onChange,
    error: () => {},
  });
  return () => sub.unsubscribe();
}

export function buildDocumentViewerUrl(params: {
  materialId?: string | null;
  docId?: string | null;
  page?: number | null;
  title?: string | null;
}): string {
  const search = new URLSearchParams();
  if (params.materialId) search.set('materialId', params.materialId);
  if (params.docId) search.set('docId', params.docId);
  if (params.page != null && Number.isFinite(params.page) && params.page > 0) {
    search.set('page', String(Math.floor(params.page)));
  }
  if (params.title) search.set('title', params.title);

  if (typeof window !== 'undefined') {
    return `${window.location.origin}${window.location.pathname}#/document-viewer?${search.toString()}`;
  }
  return `#/document-viewer?${search.toString()}`;
}

export function openPersonalDocumentInNewTab(params: {
  materialId?: string | null;
  docId?: string | null;
  page?: number | null;
  title?: string | null;
}): { opened: boolean; url: string } {
  const url = buildDocumentViewerUrl(params);
  if (typeof window === 'undefined') return { opened: false, url };
  const win = window.open(url, '_blank');
  return { opened: Boolean(win), url };
}

export type DocumentAccessCheckTarget =
  | string
  | null
  | {
      requestedMaterialId?: string | null;
      docId?: string | null;
    };

/**
 * Checks IndexedDB directly to enforce exam access policy in the standalone Document Viewer tab.
 * Prevents bypassing strict exam / closed-book rules or spoofing docId/materialId bindings.
 * Fails closed on any storage lookup error.
 */
export async function checkDocumentAccessDuringActiveExams(
  target: DocumentAccessCheckTarget,
  storage: DbStudioDatabase = db,
): Promise<{ allowed: boolean; reason: string | null; warning: string | null }> {
  const requestedMaterialId =
    typeof target === 'object' && target !== null
      ? (target.requestedMaterialId ?? null)
      : target;
  const docId =
    typeof target === 'object' && target !== null
      ? (target.docId ?? null)
      : null;

  try {
    let linkedMaterialFromDoc: string | null = null;
    if (docId) {
      const personalDoc = await storage.personalDocuments.get(docId);
      if (requestedMaterialId) {
        if (!personalDoc || personalDoc.linkedMaterialId !== requestedMaterialId) {
          return {
            allowed: false,
            reason:
              'Tham số tài liệu không khớp (docId và materialId không đồng nhất). Truy cập bị từ chối để bảo vệ tính toàn vẹn bài thi.',
            warning: null,
          };
        }
      } else if (!personalDoc) {
        return {
          allowed: false,
          reason: 'Không tìm thấy bản ghi tài liệu cá nhân khớp với docId được yêu cầu.',
          warning: null,
        };
      }
      linkedMaterialFromDoc = personalDoc.linkedMaterialId ?? null;
    }

    const effectiveMaterialId = requestedMaterialId ?? linkedMaterialFromDoc;
    const entry = effectiveMaterialId ? SOURCE_CATALOG_BY_ID[effectiveMaterialId] : undefined;
    const containsAnswer = entry?.containsAnswer ?? 'unknown';
    const originalExam = isOriginalExamDocument(entry);
    const examWarning = getOriginalExamAnswerWarning(entry);

    const [gk2Active, finalActive, sqlActive] = await Promise.all([
      storage.mockExamSessions.where('status').equals('in_progress').toArray(),
      storage.finalMockExamSessions.where('status').equals('in_progress').toArray(),
      storage.sqlMockExamSessions.where('status').equals('active').toArray(),
    ]);

    let activeExamWarning: string | null = null;

    for (const session of gk2Active) {
      if ((session.accessMode ?? 'strict_exam') === 'strict_exam') {
        if (!originalExam) {
          return {
            allowed: false,
            reason:
              'Bạn đang trong phiên thi thử GK2 (Mô phỏng thi thật). Slide kiến thức và tài liệu hướng dẫn đang bị khóa cho đến khi nộp bài; chỉ được mở trực tiếp Đề thi nguyên bản.',
            warning: null,
          };
        }
        activeExamWarning = activeExamWarning ?? examWarning;
      }
    }

    for (const session of finalActive) {
      if ((session.accessMode ?? 'strict_exam') === 'strict_exam') {
        if (!originalExam) {
          return {
            allowed: false,
            reason:
              'Bạn đang trong phiên thi thử Cuối kỳ (Mô phỏng thi thật). Slide kiến thức và tài liệu hướng dẫn đang bị khóa cho đến khi nộp bài; chỉ được mở trực tiếp Đề thi nguyên bản.',
            warning: null,
          };
        }
        activeExamWarning = activeExamWarning ?? examWarning;
      }
    }

    for (const session of sqlActive) {
      const assistance = getSqlMockExamAssistance(session, SQL_EXAM_SETS);
      if (assistance !== 'open_book') {
        if (!originalExam) {
          return {
            allowed: false,
            reason:
              'Phiên thi thử SQL đang ở chế độ Closed-book: slide kiến thức và tài liệu hướng dẫn bị khóa; chỉ được mở trực tiếp Đề thi nguyên bản.',
            warning: null,
          };
        }
        activeExamWarning = activeExamWarning ?? examWarning;
        continue;
      }
      if (!originalExam && (!entry || containsAnswer !== false)) {
        return {
          allowed: false,
          reason:
            containsAnswer === true
              ? 'Tài liệu hướng dẫn chứa đáp án bị khóa trong lúc đang làm bài thi SQL.'
              : 'Chỉ được mở slide/tài liệu đã xác nhận không chứa đáp án (hoặc đề thi nguyên bản) khi đang thi SQL (Open-book).',
          warning: null,
        };
      }
      if (originalExam) {
        activeExamWarning = activeExamWarning ?? examWarning;
      }
    }

    if (gk2Active.some((s) => (s.accessMode ?? 'strict_exam') === 'practice_with_source') ||
        finalActive.some((s) => (s.accessMode ?? 'strict_exam') === 'practice_with_source')) {
      activeExamWarning = activeExamWarning ?? examWarning;
    }

    return { allowed: true, reason: null, warning: activeExamWarning };
  } catch {
    return {
      allowed: false,
      reason:
        'Không thể xác minh trạng thái phiên thi đang hoạt động trong bộ nhớ trình duyệt. Truy cập tài liệu tạm thời bị khóa để đảm bảo an toàn.',
      warning: null,
    };
  }
}
