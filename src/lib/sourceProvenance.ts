import { ALL_KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { SOURCE_CATALOG_BY_ID, type PublicLinkStatus, type SourceCatalogEntry } from '@/data/sourceCatalog';
import type { QuestionSource } from '@/types/spec';
import { formatDerivedFromLabel as formatTopicDerivedFromLabel } from '@/lib/topicLabels';

export type ProvenanceViewMode =
  | 'practice'
  | 'mock_exam_active'
  | 'mock_exam_practice_source'
  | 'mock_exam_open_book'
  | 'mock_exam_review'
  | 'mistakes'
  | 'library'
  | 'roadmap';

export type ProvenanceCategory =
  | 'original_exam'
  | 'adapted_exam'
  | 'synthesized_multi_source'
  | 'authored_from_source'
  | 'independent_authored';

export interface ResolvedDocumentTarget {
  materialId: string | null;
  title: string;
  localFileName: string | null;
  page: number | null;
  pages: number[];
  relationKind: 'primary_source' | 'alternate_source' | 'knowledge_slide';
  note: string | null;
  publicUrl: string | null;
  isOriginalExam: boolean;
  lockedInExam: boolean;
  lockReason: string | null;
  answerWarning: string | null;
}

export interface ResolvedSourceProvenance {
  materialId: string | null;
  documentTitle: string;
  localFileName: string | null;
  examLabel: string | null;
  questionCode: string | null;
  page: number | null;
  pageOrSlide: string | null;
  isSynthetic: boolean;
  derivedFrom: string | null;
  adaptationNote: string | null;
  provenanceCategory: ProvenanceCategory;
  provenanceCategoryLabel: string;
  targets: ResolvedDocumentTarget[];
  publicUrl: string | null;
  urlVerifiedAt: string | null;
  publicLinkStatus: PublicLinkStatus | 'synthetic';
  statusMessage: string;
  linkHiddenDuringExam: boolean;
  answerWarning: string | null;
}

function extractPageNumber(source: QuestionSource): number | null {
  if (source.page != null && Number.isFinite(source.page)) return source.page;
  const note = source.note ?? '';
  const slideMatch = /(?:slide|trang)\s*(\d+)/i.exec(note);
  if (slideMatch) return Number(slideMatch[1]);
  return null;
}

function extractPageOrSlide(source: QuestionSource, entry: SourceCatalogEntry | undefined): string | null {
  const num = extractPageNumber(source);
  if (num != null) {
    return entry?.category === 'slide' ? `Slide/Trang ${num}` : `Trang ${num}`;
  }
  return null;
}

function buildExamLabel(source: QuestionSource): string | null {
  const parts: string[] = [];
  if (source.exam) parts.push(source.exam);
  if (source.year && !/^K\d+$/i.test(source.year.trim())) {
    parts.push(`Năm ${source.year}`);
  }
  if (source.shift) parts.push(source.shift);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function formatDerivedFromLabel(derivedFrom: string): string {
  const clean = derivedFrom.trim();
  if (!clean) return 'tài liệu chuẩn hóa HUST';
  if (clean.startsWith('syllabus:')) {
    const kId = clean.slice('syllabus:'.length);
    return ALL_KNOWLEDGE_BY_ID[kId]?.title ?? 'Chuyên đề kiến thức';
  }
  const catalogEntry = SOURCE_CATALOG_BY_ID[clean];
  if (catalogEntry) return catalogEntry.title;
  return formatTopicDerivedFromLabel(clean);
}

const ORIGINAL_EXAM_CATEGORIES = new Set<SourceCatalogEntry['category']>([
  'midterm_exam',
  'final_exam',
  'lab_exam',
  'lab_sample',
  'lab_exercise',
]);

export const ORIGINAL_EXAM_ANSWER_WARNING =
  'Lưu ý: Tài liệu gốc này có chứa đáp án/lời giải tham khảo — chỉ đối chiếu đề bài, tự giữ tính trung thực khi làm bài.';

export function isOriginalExamDocument(entry: SourceCatalogEntry | undefined): boolean {
  if (!entry) return false;
  return ORIGINAL_EXAM_CATEGORIES.has(entry.category);
}

export function getOriginalExamAnswerWarning(
  entry: SourceCatalogEntry | undefined,
): string | null {
  if (!isOriginalExamDocument(entry)) return null;
  if (entry?.containsAnswer === true) {
    return ORIGINAL_EXAM_ANSWER_WARNING;
  }
  if (entry?.containsAnswer === 'unknown') {
    return 'Lưu ý: Tài liệu gốc này chưa xác minh có kèm đáp án hay không — đồng hồ làm bài vẫn tiếp tục chạy khi bạn mở xem.';
  }
  return null;
}

export function isTargetLockedInExam(
  entry: SourceCatalogEntry | undefined,
  mode: ProvenanceViewMode,
): { locked: boolean; reason: string | null } {
  const containsAnswer = entry?.containsAnswer ?? 'unknown';
  const originalExam = isOriginalExamDocument(entry);

  if (mode === 'mock_exam_active') {
    if (originalExam) {
      return { locked: false, reason: null };
    }
    return {
      locked: true,
      reason:
        'Slide kiến thức và tài liệu hướng dẫn bị khóa trong chế độ mô phỏng thi thật (Closed-book). Chỉ đề thi nguyên bản được mở để đối chiếu; sẽ mở lại toàn bộ sau khi nộp bài.',
    };
  }

  if (mode === 'mock_exam_open_book') {
    if (originalExam) {
      return { locked: false, reason: null };
    }
    if (!entry || containsAnswer !== false) {
      return {
        locked: true,
        reason:
          containsAnswer === true
            ? 'Tài liệu hướng dẫn chứa đáp án bị khóa trong khi đang làm bài Open-book.'
            : 'Chỉ được mở slide/tài liệu đã xác nhận không chứa đáp án (hoặc đề thi nguyên bản) trong khi đang làm bài Open-book.',
      };
    }
    return { locked: false, reason: null };
  }

  return { locked: false, reason: null };
}

export function resolveQuestionSourceProvenance(
  input: {
    source: QuestionSource;
    discrepancyNote?: string | null;
    alternateMaterialIds?: string[];
    relatedKnowledgeIds?: string[];
  },
  context: {
    mode: ProvenanceViewMode;
  },
): ResolvedSourceProvenance {
  const {
    source,
    discrepancyNote,
    alternateMaterialIds = [],
    relatedKnowledgeIds = [],
  } = input;
  const entry = source.materialId ? SOURCE_CATALOG_BY_ID[source.materialId] : undefined;

  const isSynthetic = Boolean(source.isSynthetic);
  const examLabel = buildExamLabel(source);
  const page = extractPageNumber(source);
  const pageOrSlide = extractPageOrSlide(source, entry);
  const adaptationNote =
    context.mode === 'mock_exam_active'
      ? null
      : [source.note, discrepancyNote].filter((v): v is string => Boolean(v && v.trim())).join(' — ') ||
        null;

  const isActiveExamMode =
    context.mode === 'mock_exam_active' ||
    context.mode === 'mock_exam_open_book' ||
    context.mode === 'mock_exam_practice_source';

  // Build resolved multi-source targets
  const targets: ResolvedDocumentTarget[] = [];
  const seenMaterialIds = new Set<string>();

  const pushTarget = (
    materialId: string | null,
    relationKind: ResolvedDocumentTarget['relationKind'],
    targetPage: number | null,
    targetPages: number[] = [],
    note: string | null = null,
  ) => {
    if (!materialId) return;
    const key = `${materialId}:${targetPages.join(',')}`;
    if (seenMaterialIds.has(materialId) && relationKind !== 'knowledge_slide') return;
    if (seenMaterialIds.has(key)) return;
    seenMaterialIds.add(materialId);
    seenMaterialIds.add(key);

    const cat = SOURCE_CATALOG_BY_ID[materialId];
    const lock = isTargetLockedInExam(cat, context.mode);
    const originalExam = isOriginalExamDocument(cat);
    const answerWarning = !lock.locked && isActiveExamMode ? getOriginalExamAnswerWarning(cat) : null;
    targets.push({
      materialId,
      title: cat?.title ?? materialId,
      localFileName: cat?.localFileName ?? null,
      page: targetPage ?? targetPages[0] ?? null,
      pages: targetPages.length > 0 ? targetPages : targetPage != null ? [targetPage] : [],
      relationKind,
      note: note ?? cat?.notes ?? null,
      publicUrl:
        !lock.locked && cat?.publicUrl && cat.publicLinkStatus !== 'no_verified_public_url'
          ? cat.publicUrl
          : null,
      isOriginalExam: originalExam,
      lockedInExam: lock.locked,
      lockReason: lock.reason,
      answerWarning,
    });
  };

  if (source.materialId) {
    pushTarget(source.materialId, 'primary_source', page, page != null ? [page] : [], adaptationNote);
  }
  for (const altId of alternateMaterialIds) {
    pushTarget(altId, 'alternate_source', null, []);
  }
  if (isSynthetic && relatedKnowledgeIds.length > 0) {
    for (const kid of relatedKnowledgeIds) {
      const article = ALL_KNOWLEDGE_BY_ID[kid];
      if (!article) continue;
      for (const ref of article.sourceReferences) {
        if (SOURCE_CATALOG_BY_ID[ref.materialId]) {
          pushTarget(
            ref.materialId,
            'knowledge_slide',
            ref.pages[0] ?? null,
            ref.pages,
            `Slide kiến thức liên quan: ${article.title}`,
          );
        }
      }
    }
  }

  let provenanceCategory: ProvenanceCategory;
  let provenanceCategoryLabel: string;
  if (!isSynthetic) {
    if (alternateMaterialIds.length > 0) {
      provenanceCategory = 'synthesized_multi_source';
      provenanceCategoryLabel = 'Đề tổng hợp từ nhiều nguồn';
    } else if (adaptationNote) {
      provenanceCategory = 'adapted_exam';
      provenanceCategoryLabel = 'Đề gốc có điều chỉnh';
    } else {
      provenanceCategory = 'original_exam';
      provenanceCategoryLabel = 'Đề nguyên bản';
    }
  } else if (targets.length > 0) {
    if (targets.length > 1) {
      provenanceCategory = 'synthesized_multi_source';
      provenanceCategoryLabel = 'Tổng hợp từ nhiều tài liệu nguồn';
    } else {
      provenanceCategory = 'authored_from_source';
      provenanceCategoryLabel = 'Biên soạn từ tài liệu nguồn';
    }
  } else {
    provenanceCategory = 'independent_authored';
    provenanceCategoryLabel = 'Tự biên soạn độc lập';
  }

  const primaryLock = isTargetLockedInExam(entry, context.mode);
  const primaryAnswerWarning =
    !primaryLock.locked && isActiveExamMode ? getOriginalExamAnswerWarning(entry) : null;

  if (isSynthetic) {
    return {
      materialId: source.materialId,
      documentTitle: entry?.title ?? (source.exam || 'Câu tự biên soạn trong DB Studio'),
      localFileName: entry?.localFileName ?? null,
      examLabel,
      questionCode: source.questionNumber,
      page,
      pageOrSlide,
      isSynthetic: true,
      derivedFrom: source.derivedFrom,
      adaptationNote,
      provenanceCategory,
      provenanceCategoryLabel,
      targets,
      publicUrl: null,
      urlVerifiedAt: null,
      publicLinkStatus: 'synthetic',
      statusMessage: primaryLock.locked
        ? primaryLock.reason!
        : targets.length > 0
          ? `Câu tự biên soạn đối chiếu từ ${targets.length} tài liệu nguồn môn học${source.derivedFrom ? ` (${formatDerivedFromLabel(source.derivedFrom)})` : ''}.`
          : source.derivedFrom
            ? `Câu tự biên soạn (biến thể từ ${formatDerivedFromLabel(source.derivedFrom)}), không phải đề thi gốc.`
            : 'Câu tự biên soạn phục vụ luyện tập, kiểm chứng bằng thuật toán/MySQL.',
      linkHiddenDuringExam: primaryLock.locked,
      answerWarning: primaryAnswerWarning,
    };
  }

  const documentTitle = entry?.title ?? source.exam ?? 'Tài liệu môn CSDL (chưa rõ mã)';

  if (primaryLock.locked) {
    return {
      materialId: source.materialId,
      documentTitle,
      localFileName: entry?.localFileName ?? null,
      examLabel,
      questionCode: source.questionNumber,
      page,
      pageOrSlide,
      isSynthetic: false,
      derivedFrom: source.derivedFrom,
      adaptationNote,
      provenanceCategory,
      provenanceCategoryLabel,
      targets,
      publicUrl: null,
      urlVerifiedAt: null,
      publicLinkStatus: 'no_verified_public_url',
      statusMessage:
        'Liên kết tài liệu gốc được ẩn trong lúc đang làm bài thi thử (tài liệu hướng dẫn/slide bị khóa trong chế độ này). Sẽ hiển thị lại trong phần xem lại sau khi nộp.',
      linkHiddenDuringExam: true,
      answerWarning: null,
    };
  }

  if (entry?.publicUrl && entry.publicLinkStatus !== 'no_verified_public_url') {
    return {
      materialId: source.materialId,
      documentTitle,
      localFileName: entry.localFileName,
      examLabel,
      questionCode: source.questionNumber,
      page,
      pageOrSlide,
      isSynthetic: false,
      derivedFrom: source.derivedFrom,
      adaptationNote,
      provenanceCategory,
      provenanceCategoryLabel,
      targets,
      publicUrl: entry.publicUrl,
      urlVerifiedAt: entry.urlVerifiedAt,
      publicLinkStatus: entry.publicLinkStatus,
      statusMessage: entry.urlVerifiedAt
        ? `Link công khai đã kiểm tra ngày ${entry.urlVerifiedAt}. Mở tab mới, không làm mất bài đang làm.`
        : 'Link công khai mở ở tab mới, không làm mất bài đang làm.',
      linkHiddenDuringExam: false,
      answerWarning: primaryAnswerWarning,
    };
  }

  return {
    materialId: source.materialId,
    documentTitle,
    localFileName: entry?.localFileName ?? null,
    examLabel,
    questionCode: source.questionNumber,
    page,
    pageOrSlide,
    isSynthetic: false,
    derivedFrom: source.derivedFrom,
    adaptationNote,
    provenanceCategory,
    provenanceCategoryLabel,
    targets,
    publicUrl: null,
    urlVerifiedAt: null,
    publicLinkStatus: 'no_verified_public_url',
      statusMessage:
        context.mode === 'mock_exam_practice_source' || context.mode === 'mock_exam_open_book' || context.mode === 'mock_exam_active'
          ? 'Cho phép mở đề gốc ở tab mới trong lúc làm bài (đồng hồ vẫn tiếp tục chạy).'
          : 'Chưa có link công khai được xác minh — tài liệu gốc được tích hợp sẵn offline trong Kho tài liệu DB Studio.',
    linkHiddenDuringExam: false,
    answerWarning: primaryAnswerWarning,
  };
}
