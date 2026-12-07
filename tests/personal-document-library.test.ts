import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { SOURCE_CATALOG_BY_ID } from '@/data/sourceCatalog';
import { DbStudioDatabase } from '@/storage/db';
import {
  checkDocumentAccessDuringActiveExams,
  computeBlobSha256,
  deletePersonalDocument,
  importPersonalDocumentFiles,
  linkPersonalDocument,
} from '@/lib/personalDocumentLibrary';

describe('Personal Document Library, Exam Access Hardening & Dexie v6 Migration', () => {
  it('upgrades Dexie v5 to v6 preserving existing records and adds personalDocuments store', async () => {
    const dbName = `dbstudio-v5-to-v6-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const v5 = new Dexie(dbName);
    v5.version(5).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
      mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
      mockExamSessions: 'sessionId, examId, status, startedAt',
      sqlMockExamSessions: 'sessionId, examSetId, status, startedAt',
      lessonProgress: 'articleId, markedReadAt',
      sqlExamSubmissions: 'submissionId, source, submittedAt',
      sqlExamGradingResults: 'submissionId',
      finalMockExamSessions: 'sessionId, presetId, status, startedAt',
    });
    await v5.open();
    await v5.table('preferences').put({ key: 'theme', value: 'ivory' });
    v5.close();

    const upgraded = new DbStudioDatabase(dbName);
    await upgraded.open();
    expect(upgraded.verno).toBe(8);
    expect(upgraded.tables.some((t) => t.name === 'personalDocuments')).toBe(true);
    expect((await upgraded.preferences.get('theme'))?.value).toBe('ivory');
    upgraded.close();
  });

  it('auto-links exact SHA-256 matches and blocks silent override when filename matches but hash differs', async () => {
    const dbName = `dbstudio-pdl-hash-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const storage = new DbStudioDatabase(dbName);
    await storage.open();

    const targetCatalog = SOURCE_CATALOG_BY_ID['slide-hust-07-fd'];
    expect(targetCatalog).toBeDefined();
    expect(targetCatalog.expectedSha256Prefix).toBeTruthy();

    const mismatchFile = new File(['wrong bytes for this file'], targetCatalog.localFileName, {
      type: 'application/pdf',
    });
    const mismatchSummary = await importPersonalDocumentFiles([mismatchFile], { storage });
    expect(mismatchSummary.imported).toBe(1);
    expect(mismatchSummary.autoLinked).toBe(0);
    expect(mismatchSummary.needsConfirmation).toBe(1);
    expect(mismatchSummary.records[0].matchConfidence).toBe('hash_mismatch_pending');
    expect(mismatchSummary.records[0].linkedMaterialId).toBeNull();
    expect(mismatchSummary.records[0].suggestedMaterialId).toBe(targetCatalog.materialId);

    const confirmed = await linkPersonalDocument(
      mismatchSummary.records[0].docId,
      targetCatalog.materialId,
      'manual',
      storage,
    );
    expect(confirmed?.linkedMaterialId).toBe(targetCatalog.materialId);
    expect(confirmed?.matchConfidence).toBe('manual');

    const unlinked = await linkPersonalDocument(mismatchSummary.records[0].docId, null, 'unlinked', storage);
    expect(unlinked?.linkedMaterialId).toBeNull();
    await deletePersonalDocument(mismatchSummary.records[0].docId, storage);
    expect(await storage.personalDocuments.count()).toBe(0);

    const hash = await computeBlobSha256(new Blob(['hello db studio']));
    expect(hash).toMatch(/^[0-9a-f]{16,64}$/);
    storage.close();
  });

  it('blocks ALL docs including slides during strict GK2 & Final Theory exams, rejects spoofed docId/materialId bindings, enforces SQL open-book whitelist, and fails closed on storage errors', async () => {
    const dbName = `dbstudio-pdl-access-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const storage = new DbStudioDatabase(dbName);
    await storage.open();

    // Import an unlinked doc and a linked answer doc for binding/spoofing checks
    const importedAnswer = await importPersonalDocumentFiles(
      [new File(['answer content'], 'answer.pdf', { type: 'application/pdf' })],
      { targetMaterialId: 'exam-moodle-ck-2020', storage },
    );
    const answerDocId = importedAnswer.records[0].docId;
    await linkPersonalDocument(answerDocId, 'exam-moodle-ck-2020', 'manual', storage);

    const importedUnlinked = await importPersonalDocumentFiles(
      [new File(['personal notes'], 'my-notes.pdf', { type: 'application/pdf' })],
      { storage },
    );
    const unlinkedDocId = importedUnlinked.records[0].docId;

    // 1. Outside exams: matching bindings & catalog materials allowed
    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(true);
    expect((await checkDocumentAccessDuringActiveExams({ requestedMaterialId: null }, storage)).allowed).toBe(true);
    expect(
      (await checkDocumentAccessDuringActiveExams(
        { requestedMaterialId: 'exam-moodle-ck-2020', docId: answerDocId },
        storage,
      )).allowed,
    ).toBe(true);

    // 2. Spoofing docId + mismatched materialId MUST ALWAYS be denied
    const spoofed = await checkDocumentAccessDuringActiveExams(
      { requestedMaterialId: 'slide-khang-c3', docId: answerDocId },
      storage,
    );
    expect(spoofed.allowed).toBe(false);
    expect(spoofed.reason).toContain('không khớp');

    // Nonexistent docId denied
    expect(
      (await checkDocumentAccessDuringActiveExams({ docId: 'nonexistent-doc' }, storage)).allowed,
    ).toBe(false);

    // 3. Strict GK2 mock exam allows original exams (with warning when containsAnswer != false),
    // while blocking slides, guides, unlinked personal docs, and null targets
    await storage.mockExamSessions.put({
      sessionId: 'gk2-strict-1',
      examId: 'gk2-test',
      examTitle: 'GK2 Test',
      isSynthetic: false,
      status: 'in_progress',
      accessMode: 'strict_exam',
      durationMinutes: 45,
      startedAt: 100,
      deadlineAt: 200,
      activeQuestionId: '',
      flaggedQuestionIds: [],
      answers: {},
      chaseGrids: {},
      scratchpads: {},
      selfCheckedRubrics: {},
    });

    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(false);
    expect((await checkDocumentAccessDuringActiveExams('lab-guide-1', storage)).allowed).toBe(false);
    const gk2OrigAccess = await checkDocumentAccessDuringActiveExams('exam-khang-gk', storage);
    expect(gk2OrigAccess.allowed).toBe(true);
    expect(gk2OrigAccess.warning).toBeTruthy();
    const gk2SampleNoAnswer = await checkDocumentAccessDuringActiveExams('lab-sample-qlchuyenbay', storage);
    expect(gk2SampleNoAnswer.allowed).toBe(true);
    expect(gk2SampleNoAnswer.warning).toBeNull();
    expect((await checkDocumentAccessDuringActiveExams(null, storage)).allowed).toBe(false);

    // Practice-with-source GK2 session allows slides as well
    await storage.mockExamSessions.update('gk2-strict-1', { accessMode: 'practice_with_source' });
    expect((await checkDocumentAccessDuringActiveExams('exam-khang-gk', storage)).allowed).toBe(true);
    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(true);
    await storage.mockExamSessions.clear();

    // 4. Strict Final Theory mock exam keeps slides blocked, allows original exams with answer warning
    await storage.finalMockExamSessions.put({
      sessionId: 'final-strict-1',
      presetId: 'full-25',
      examTitle: 'Final 25',
      isConfigurableCustom: false,
      config: { chapterIds: [], questionCount: 25, durationMinutes: 60, includeInputTypes: true },
      status: 'in_progress',
      accessMode: 'strict_exam',
      durationMinutes: 60,
      startedAt: 100,
      deadlineAt: 200,
      activeQuestionId: '',
      orderedQuestionIds: [],
      flaggedQuestionIds: [],
      answers: {},
    });
    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(false);
    const finalOrigAccess = await checkDocumentAccessDuringActiveExams('exam-moodle-ck-2020', storage);
    expect(finalOrigAccess.allowed).toBe(true);
    expect(finalOrigAccess.warning).toContain('đáp án');
    await storage.finalMockExamSessions.update('final-strict-1', { accessMode: 'practice_with_source' });
    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(true);
    await storage.finalMockExamSessions.clear();

    // 5. Active closed-book SQL mock exam blocks slides/null, allows original exams
    await storage.sqlMockExamSessions.put({
      sessionId: 'sql-cb-1',
      examSetId: 'cuoi-ky-thu-20252',
      mode: 'closed_book',
      assistanceRule: 'closed_book',
      revision: 1,
      status: 'active',
      snapshot: {
        title: 'SQL Mock',
        semester: null,
        examCode: null,
        examType: 'final',
        totalPoints: 10,
        durationMinutes: 60,
        originalExamRule: 'Không sử dụng tài liệu',
        dataProvenance: 'original',
        questions: [],
      },
      startedAt: 100,
      deadlineAt: 200,
      activeQuestionId: '',
      drafts: {},
      flaggedQuestionIds: [],
    });
    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(false);
    expect((await checkDocumentAccessDuringActiveExams('lab-ck-20252', storage)).allowed).toBe(true);
    expect((await checkDocumentAccessDuringActiveExams('exam-moodle-ck-2020', storage)).allowed).toBe(true);
    expect((await checkDocumentAccessDuringActiveExams(null, storage)).allowed).toBe(false);

    // 6. SQL open_book allows safe slides & original exams; rejects unlinked personal docs and null
    await storage.sqlMockExamSessions.update('sql-cb-1', { mode: 'open_book', assistanceRule: 'open_book' });
    expect((await checkDocumentAccessDuringActiveExams('slide-khang-c3', storage)).allowed).toBe(true);
    const sqlOpenOrig = await checkDocumentAccessDuringActiveExams('exam-khang-gk', storage);
    expect(sqlOpenOrig.allowed).toBe(true);
    expect(sqlOpenOrig.warning).toBeTruthy();
    expect((await checkDocumentAccessDuringActiveExams({ docId: unlinkedDocId }, storage)).allowed).toBe(false);
    expect((await checkDocumentAccessDuringActiveExams(null, storage)).allowed).toBe(false);
    await storage.sqlMockExamSessions.clear();

    // 7. Fail-closed on IndexedDB / storage failure
    const brokenStorage = {
      personalDocuments: {
        get: async () => {
          throw new Error('IndexedDB unavailable');
        },
      },
      mockExamSessions: {
        where: () => {
          throw new Error('IndexedDB unavailable');
        },
      },
    } as unknown as DbStudioDatabase;
    const failedClosed = await checkDocumentAccessDuringActiveExams('slide-khang-c3', brokenStorage);
    expect(failedClosed.allowed).toBe(false);
    expect(failedClosed.reason).toContain('Không thể xác minh');

    storage.close();
  });
});
