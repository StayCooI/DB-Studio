import { describe, expect, it } from 'vitest';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import {
  buildFinalMockExamQuestionIds,
  createFinalMockExamSession,
  FINAL_MOCK_DURATION_OPTIONS,
  FINAL_MOCK_EXAM_PRESETS,
  FINAL_MOCK_QUESTION_COUNT_OPTIONS,
  resolveEffectiveFinalMockConfig,
} from '@/features/final-theory/finalMockExam';

describe('Final Mock Exam Configuration Sync (P1 Bug Fix)', () => {
  it('ensures default config values exist inside exported UI select options', () => {
    const preset = FINAL_MOCK_EXAM_PRESETS[0];
    expect(FINAL_MOCK_QUESTION_COUNT_OPTIONS).toContain(preset.defaultConfig.questionCount);
    expect(FINAL_MOCK_DURATION_OPTIONS).toContain(preset.defaultConfig.durationMinutes);
  });

  it('honors selected 10 questions and 15 minutes accurately without reverting to 25/40', () => {
    const requested = {
      chapterIds: ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'],
      questionCount: 10,
      durationMinutes: 15,
      includeInputTypes: true,
    };
    const orderedQuestionIds = buildFinalMockExamQuestionIds(
      'final-theory-ch1-6',
      requested,
      FINAL_THEORY_VERIFIED_QUESTIONS,
    );
    const { config, clampedByPool } = resolveEffectiveFinalMockConfig(
      requested,
      orderedQuestionIds.length,
    );
    const session = createFinalMockExamSession({
      presetId: 'final-theory-ch1-6',
      examTitle: 'Đề 10 câu 15 phút',
      isConfigurableCustom: true,
      config,
      orderedQuestionIds,
      now: 1_700_000_000_000,
    });

    expect(clampedByPool).toBe(false);
    expect(orderedQuestionIds).toHaveLength(10);
    expect(session.orderedQuestionIds).toHaveLength(10);
    expect(session.durationMinutes).toBe(15);
    expect(session.deadlineAt - session.startedAt).toBe(15 * 60_000);
    expect(session.accessMode).toBe('strict_exam');
  });

  it('clamps questionCount cleanly only when filtered pool is smaller than requested', () => {
    const { config, clampedByPool } = resolveEffectiveFinalMockConfig(
      {
        chapterIds: ['ch5'],
        questionCount: 40,
        durationMinutes: 60,
        includeInputTypes: false,
      },
      12,
    );
    expect(clampedByPool).toBe(true);
    expect(config.questionCount).toBe(12);
    expect(config.durationMinutes).toBe(60);
  });
});
