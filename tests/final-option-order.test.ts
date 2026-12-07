import { describe, expect, it } from 'vitest';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { getMockExamOptions, getPracticeOptions } from '@/lib/finalOptionOrder';
import type { MultipleChoiceQuestion, SingleChoiceQuestion } from '@/types/spec';
import {
  formatFinalCorrectAnswer,
  formatFinalUserAnswer,
  gradeFinalTheoryQuestion,
} from '@/lib/finalTheoryGrader';

describe('Final Theory Deterministic Option Shuffling & Integrity', () => {
  it('distributes correctOptionId across all 4 positions for shuffle-enabled single_choice questions (259 total single_choice)', () => {
    const singleChoice = FINAL_THEORY_VERIFIED_QUESTIONS.filter((q) => q.type === 'single_choice');
    expect(singleChoice).toHaveLength(259);

    const shuffleable = singleChoice.filter((q) => !q.disableOptionShuffle);
    expect(shuffleable.length).toBeGreaterThan(200);

    const counts = [0, 0, 0, 0];
    for (const q of shuffleable) {
      const shuffled = getPracticeOptions(q.id, q.options);
      expect(shuffled).toHaveLength(q.options.length);
      expect(new Set(shuffled.map((o) => o.id))).toEqual(new Set(q.options.map((o) => o.id)));
      const idx = shuffled.findIndex((o) => o.id === q.answer.correctOptionId);
      expect(idx).toBeGreaterThanOrEqual(0);
      counts[idx] += 1;
    }

    for (const c of counts) {
      expect(c).toBeGreaterThan(0);
      expect(c / shuffleable.length).toBeLessThanOrEqual(0.45);
    }
  });

  it('preserves exact option order when disableOptionShuffle is true in Practice and Mock Exam', () => {
    const locked = FINAL_THEORY_VERIFIED_QUESTIONS.filter(
      (q): q is SingleChoiceQuestion | MultipleChoiceQuestion =>
        (q.type === 'single_choice' || q.type === 'multiple_choice') &&
        q.disableOptionShuffle === true,
    );
    expect(locked.length).toBeGreaterThan(0);
    for (const q of locked) {
      expect(getPracticeOptions(q.id, q.options, true).map((o) => o.id)).toEqual(q.options.map((o) => o.id));
      expect(getMockExamOptions('sess-1', q.id, q.options, true).map((o) => o.id)).toEqual(
        q.options.map((o) => o.id),
      );
    }
  });

  it('is deterministic for Practice and session-scoped for Mock Exam across reloads', () => {
    const q = FINAL_THEORY_VERIFIED_QUESTIONS.find((item) => item.type === 'single_choice')!;
    const p1 = getPracticeOptions(q.id, q.options);
    const p2 = getPracticeOptions(q.id, q.options);
    expect(p1.map((o) => o.id)).toEqual(p2.map((o) => o.id));

    const m1a = getMockExamOptions('session-alpha', q.id, q.options);
    const m1b = getMockExamOptions('session-alpha', q.id, q.options);
    expect(m1a.map((o) => o.id)).toEqual(m1b.map((o) => o.id));

    const sc = FINAL_THEORY_VERIFIED_QUESTIONS.filter((item) => item.type === 'single_choice').slice(0, 10);
    const diffCount = sc.filter((item) => {
      const a = getMockExamOptions('session-alpha', item.id, item.options).map((o) => o.id).join(',');
      const b = getMockExamOptions('session-beta', item.id, item.options).map((o) => o.id).join(',');
      return a !== b;
    }).length;
    expect(diffCount).toBeGreaterThan(0);
  });

  it('grades by option.id and formats displayed A/B/C/D letters matching shuffled order', () => {
    const sc = FINAL_THEORY_VERIFIED_QUESTIONS.find((item) => item.type === 'single_choice')!;
    const shuffled = getMockExamOptions('session-test', sc.id, sc.options);
    const correctIdx = shuffled.findIndex((o) => o.id === sc.answer.correctOptionId);
    const expectedLetter = String.fromCharCode(65 + correctIdx);

    expect(gradeFinalTheoryQuestion(sc, sc.answer.correctOptionId).status).toBe('correct');
    const formattedCorrect = formatFinalCorrectAnswer(sc, shuffled);
    const formattedUser = formatFinalUserAnswer(sc, sc.answer.correctOptionId, shuffled);
    expect(formattedCorrect.startsWith(`${expectedLetter}. `)).toBe(true);
    expect(formattedUser).toBe(formattedCorrect);

    const mc = FINAL_THEORY_VERIFIED_QUESTIONS.find((item) => item.type === 'multiple_choice')!;
    expect(gradeFinalTheoryQuestion(mc, mc.answer.correctOptionIds.join(',')).status).toBe('correct');
  });

  it('preserves pre-shuffle Mock Exam sessions and grades/formats consistently by option.id', () => {
    const sc = FINAL_THEORY_VERIFIED_QUESTIONS.find((item) => item.type === 'single_choice')!;
    const preShuffleSessionId = 'legacy-session-001';
    const displayOpts = getMockExamOptions(preShuffleSessionId, sc.id, sc.options);
    expect(gradeFinalTheoryQuestion(sc, sc.answer.correctOptionId).status).toBe('correct');
    const formatted = formatFinalUserAnswer(sc, sc.answer.correctOptionId, displayOpts);
    expect(formatted).toContain(sc.options.find((o) => o.id === sc.answer.correctOptionId)!.text);
  });

  it('contains no hardcoded opt-a..opt-d anywhere and no positional references on shuffle-enabled questions', () => {
    const forbiddenId = /opt-[a-d]/i;
    const forbiddenPositional = /tất cả các ý trên|cả A và B|cả hai đáp án trên/i;
    for (const q of FINAL_THEORY_VERIFIED_QUESTIONS) {
      expect(forbiddenId.test(q.prompt), `Forbidden id ref in prompt of ${q.id}`).toBe(false);
      expect(forbiddenId.test(JSON.stringify(q.hints)), `Forbidden id ref in hints of ${q.id}`).toBe(false);
      if (!q.disableOptionShuffle) {
        expect(forbiddenPositional.test(q.prompt), `Forbidden positional ref in prompt of ${q.id}`).toBe(false);
        expect(forbiddenPositional.test(JSON.stringify(q.hints)), `Forbidden positional ref in hints of ${q.id}`).toBe(false);
      }
      if ('options' in q && Array.isArray(q.options)) {
        for (const o of q.options) {
          expect(forbiddenId.test(o.text), `Forbidden id ref in option ${o.id} of ${q.id}`).toBe(false);
          if (!q.disableOptionShuffle) {
            expect(forbiddenPositional.test(o.text), `Forbidden positional ref in option ${o.id} of ${q.id}`).toBe(false);
          }
        }
      }
    }
  });
});
