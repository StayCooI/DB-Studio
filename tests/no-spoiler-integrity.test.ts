import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CH4_ALL_QUESTIONS } from '@/data/questionBank';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { resolveQuestionSourceProvenance } from '@/lib/sourceProvenance';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

describe('Pre-submission no-spoiler integrity (GK2 & Final Theory)', () => {
  it('GK2 normal_form titles and source.notes do not leak the NF verdict', () => {
    const nfQuestions = CH4_ALL_QUESTIONS.filter((q) => q.type === 'normal_form');
    expect(nfQuestions.length).toBeGreaterThanOrEqual(8);

    const spoilerPatterns = /\b(đạt BCNF|đạt 3NF|đạt 2NF|đạt 1NF|chỉ đạt 1NF|vi phạm 2NF|vi phạm 3NF|2NF \(|'2' \(đúng\)|'3' \(sai\)|xác nhận 2NF)\b/i;

    for (const q of nfQuestions) {
      const title = q.title ?? '';
      const note = q.source.note ?? '';
      const dn = q.discrepancyNote ?? '';
      expect(title, `${q.id} title leaks NF`).not.toMatch(/\b(chỉ đạt |vi phạm |đạt )(1NF|2NF|3NF|BCNF)\b/i);
      expect(note, `${q.id} source.note leaks NF`).not.toMatch(spoilerPatterns);
      expect(dn, `${q.id} discrepancyNote leaks NF`).not.toMatch(spoilerPatterns);
    }
  });

  it('GK2 lossless_join, dependency_preservation, and fd_equivalence titles/notes do not leak verdict', () => {
    const verdictTypes = new Set(['lossless_join', 'dependency_preservation', 'fd_equivalence']);
    for (const q of CH4_ALL_QUESTIONS.filter((item) => verdictTypes.has(item.type))) {
      const titleAndNote = `${q.title ?? ''} ${q.source.note ?? ''}`;
      expect(titleAndNote, `${q.id} leaks verdict`).not.toMatch(
        /mất PTH|không tương đương|\(mất mát\)|hàng 4 là ABD|hàng toàn a|không tạo ra được hàng toàn a/i,
      );
    }
  });

  it('GK2 candidate_key, projection, and closure notes do not give away keys or exact derived FDs', () => {
    const synKeySingle = CH4_ALL_QUESTIONS.find((q) => q.id === 'ch4-syn-key-single');
    expect(synKeySingle?.source.note ?? '').not.toContain('AC, AE, AG');
    expect(synKeySingle?.source.note ?? '').not.toContain('ABD');

    const phuong2c = CH4_ALL_QUESTIONS.find((q) => q.id === 'ch4-phuong-20232-q2c');
    expect(phuong2c?.source.note ?? '').not.toContain('AD -> G');

    const slideB4 = CH4_ALL_QUESTIONS.find((q) => q.id === 'ch4-slide-c4-b4');
    expect(slideB4?.source.note ?? '').not.toContain('CE');
  });

  it('Final Theory final-syn-short-03 title does not hint BCNF via "chặt nhất"', () => {
    const q = FINAL_THEORY_VERIFIED_QUESTIONS.find((item) => item.id === 'final-syn-short-03');
    expect(q).toBeDefined();
    expect(q?.title ?? '').not.toMatch(/chặt nhất/i);
  });

  it('NormalFormInput does not render question.source.note and FinalTheoryWorkspace gates discrepancyNote behind draft check', () => {
    const specialized = fs.readFileSync(
      path.join(REPO_ROOT, 'src/features/practice/SpecializedAnswerInputs.tsx'),
      'utf8',
    );
    expect(specialized).not.toContain('question.source.note');

    const finalWs = fs.readFileSync(
      path.join(REPO_ROOT, 'src/features/final-theory/FinalTheoryWorkspace.tsx'),
      'utf8',
    );
    expect(finalWs).toContain('Boolean(draft.lastCheckStatus) && activeQuestion.discrepancyNote');
  });

  it('resolveQuestionSourceProvenance suppresses adaptationNote in strict mock_exam_active mode while keeping slides locked', () => {
    const sample = CH4_ALL_QUESTIONS.find((q) => q.id === 'ch4-moodle-ck-2020-q5')!;
    const resolved = resolveQuestionSourceProvenance(
      { source: sample.source, discrepancyNote: sample.discrepancyNote },
      { mode: 'mock_exam_active' },
    );
    expect(resolved.adaptationNote).toBeNull();
    expect(resolved.linkHiddenDuringExam).toBe(false);
    expect(resolved.answerWarning).toBeTruthy();

    const slideBacked = CH4_ALL_QUESTIONS.find((q) => q.source.materialId === 'slide-khang-c4');
    if (slideBacked) {
      const resolvedSlide = resolveQuestionSourceProvenance(
        { source: slideBacked.source, discrepancyNote: slideBacked.discrepancyNote },
        { mode: 'mock_exam_active' },
      );
      expect(resolvedSlide.linkHiddenDuringExam).toBe(true);
      expect(resolvedSlide.adaptationNote).toBeNull();
    }
  });
});
