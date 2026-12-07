import { describe, expect, it } from 'vitest';
import { SQL_EXAM_SETS } from '../src/lib/sqlExamSets';
import { createSqlMockExamSession } from '../src/features/sql-mock-exam/sqlMockExam';
import {
  buildSqlExamExecutionScript,
  confirmSqlExamImport,
  exportSqlExamSubmission,
  getSqlExamSubmissionTarget,
  parseSqlExamSubmission,
} from '../src/features/sql-mock-exam/sqlExamSubmission';

const set = SQL_EXAM_SETS.find(({ id }) => id === 'ck-20212-qlphico')!;
const target = () => getSqlExamSubmissionTarget(set.id, set.title, set.questions);

describe('SQL exam submission files', () => {
  it('round-trips raw drafts, including unfinished SQL, marker comments and untouched questions', () => {
    const session = createSqlMockExamSession(set, { mode: 'open_book', durationMinutes: 1, sessionId: 'test' });
    const first = session.snapshot.questions[0].id;
    const second = session.snapshot.questions[1].id;
    session.drafts[first] = "  -- Question B.2\r\nSELECT 'Tiếng Việt; chưa đóng";
    session.drafts[second] = '\n-- Ghi chú\r\nSQL tùy ý  \n';
    const exported = exportSqlExamSubmission(session, '00000001');
    expect(exported.filename).toBe('00000001.sql');
    expect(exported.text).toContain('-- Question A.1\n');
    expect(exported.text).toContain('-- Question B.2\n');
    expect(exported.text).toContain(session.drafts[first]);
    expect(exported.text).not.toContain(set.questions[0].referenceSolution);
    const imported = parseSqlExamSubmission(target(), exported.text, exported.filename);
    expect(imported.studentId).toBe('00000001');
    expect(imported.examSetId).toBe(set.id);
    expect(imported.answers.map(({ questionId }) => questionId)).toEqual(session.snapshot.questions.map(({ id }) => id));
    expect(imported.answers[0]).toMatchObject({ sql: session.drafts[first], datasetId: set.questions[0].datasetId, status: 'mapped' });
    expect(imported.answers[1].sql).toBe(session.drafts[second]);
    expect(imported.answers[2].status).toBe('missing');
    expect(imported.warnings).toEqual([]);
    expect(confirmSqlExamImport(imported).status).toBe('confirmed');
    expect(() => exportSqlExamSubmission(session, '../0001')).toThrow();
  });

  it('reads BOM, CRLF, Unicode, numbered aliases, multiple statements and multiline lexical contexts', () => {
    const source = [
      '-- Question 1:', "SELECT 'Tiếng Việt; it\\'s", '-- Câu B.2', "still text''!';",
      '/* comment', '-- Câu B.2', '*/', 'SELECT `col', '-- Câu B.2', '\nname``1`; ',
      '-- Câu A.2', 'SELECT 2;', '-- B.2', 'SELECT 3;',
    ].join('\r\n');
    const parsed = parseSqlExamSubmission(target(), '\uFEFF' + source, '0002.sql');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.studentId).toBe('0002');
    expect(parsed.answers[0].sql).toBe(source.slice(source.indexOf('\r\n') + 2, source.indexOf('\r\n-- Câu A.2')));
    expect(parsed.answers[1].sql).toBe('SELECT 2;');
    expect(parsed.answers.find(({ label }) => label === 'B.2')?.sql).toBe('SELECT 3;');
  });

  it('keeps marker comments in procedures and triggers with custom and default delimiters', () => {
    const procedure = "DELIMITER $$\nCREATE PROCEDURE p() BEGIN\n  SELECT 'a;b';\n  -- Câu B.2\n  SELECT 2;\nEND$$";
    const trigger = 'CREATE TRIGGER t BEFORE INSERT ON demo FOR EACH ROW\nBEGIN\n  -- Question A.1\n  SET NEW.x = 1;\nEND$$\nDELIMITER ;';
    const defaultRoutine = 'CREATE PROCEDURE q() BEGIN\n  -- Question A.2\n  SELECT 4;\nEND;';
    const parsed = parseSqlExamSubmission(target(),
      '-- Question A.1\n' + procedure + '\n-- Câu A.2\n' + trigger + '\n-- Câu B.2\n' + defaultRoutine, 'draft.sql');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.answers[0].sql).toBe(procedure);
    expect(parsed.answers[1].sql).toBe(trigger);
    expect(parsed.answers[0].inheritedDelimiter).toBeUndefined();
    expect(parsed.answers[1].inheritedDelimiter).toBe('$$');
    expect(buildSqlExamExecutionScript(parsed.answers[1])).toBe('DELIMITER $$\n' + trigger);
    expect(parsed.answers.find(({ label }) => label === 'B.2')?.sql).toBe(defaultRoutine);
  });

  it('keeps preamble, duplicates, unmatched markers and ambiguous aliases outside mapped answers', () => {
    const exam = target();
    exam.questions[1].questionDelimiterIndex = 1;
    const parsed = parseSqlExamSubmission(exam, [
      'SELECT 0;', '-- Câu 1', 'SELECT 11;', '-- Question A.1', 'SELECT 12;',
      '-- Question A.1', 'SELECT 13;', '-- Question Z.9', 'SELECT 99;', '-- B.2',
    ].join('\n'), 'foreign.sql');
    expect(parsed.warnings.map(({ code }) => code)).toEqual(expect.arrayContaining(['unassigned', 'ambiguous', 'duplicate', 'unknown']));
    expect(parsed.answers[0].status).toBe('unresolved');
    expect(parsed.answers.find(({ label }) => label === 'B.2')?.status).toBe('missing');
    expect(parsed.unassigned.map(({ sql }) => sql)).toEqual(expect.arrayContaining(['SELECT 0;', 'SELECT 11;', 'SELECT 12;', 'SELECT 13;', 'SELECT 99;']));
    expect(confirmSqlExamImport(parsed).warnings).toEqual(parsed.warnings);
  });

  it('warns about unsafe boundaries and avoids importing an unfinished routine as another answer', () => {
    const parsed = parseSqlExamSubmission(target(), [
      '-- Question A.1', 'DELIMITER //', 'CREATE PROCEDURE p() BEGIN', 'SELECT 1;', '-- Câu A.2', 'SELECT 2;',
    ].join('\n'), 'broken.sql');
    expect(parsed.warnings.map(({ code }) => code)).toContain('unsafe');
    expect(parsed.answers[0].status).toBe('unresolved');
    expect(parsed.answers[1].status).toBe('missing');
    expect(parsed.unassigned[0].sql).toContain('-- Câu A.2');
  });

  it('rejects an export from a different set and keeps import independent from the active session', () => {
    const session = createSqlMockExamSession(set, { mode: 'open_book', durationMinutes: 1, sessionId: 'test' });
    const before = structuredClone(session);
    const { text, filename } = exportSqlExamSubmission(session, '0001');
    const parsed = parseSqlExamSubmission({ ...target(), examSetId: 'wrong-set' }, text, filename);
    expect(parsed.warnings.map(({ code }) => code)).toContain('exam_mismatch');
    expect(parsed.answers.every(({ status }) => status === 'missing')).toBe(true);
    expect(session).toEqual(before);
  });
});

describe('SQL exam import boundaries', () => {
  it('preserves a student comment that matches an export annotation and accepts CRLF framing', () => {
    const session = createSqlMockExamSession(set, { mode: 'open_book', durationMinutes: 1, sessionId: 'test' });
    session.drafts[set.questions[0].id] = '-- Chưa làm\nSELECT 1;\n\n';
    const { text, filename } = exportSqlExamSubmission(session, '0001');
    const imported = parseSqlExamSubmission(target(), '\uFEFF' + text.replaceAll('\n', '\r\n'), filename);
    expect(imported.answers[0].sql).toBe('-- Chưa làm\r\nSELECT 1;\r\n\r\n');
    expect(imported.warnings).toEqual([]);
  });

  it('keeps a frame with a mismatched label and question ID unassigned', () => {
    const session = createSqlMockExamSession(set, { mode: 'open_book', durationMinutes: 1, sessionId: 'test' });
    session.drafts[set.questions[0].id] = 'SELECT 1;';
    const { text, filename } = exportSqlExamSubmission(session, '0001');
    const imported = parseSqlExamSubmission(target(), text.replace('-- Question A.1', '-- Question B.2'), filename);
    expect(imported.warnings.map(({ code }) => code)).toContain('ambiguous');
    expect(imported.answers[0].status).toBe('unresolved');
    expect(imported.unassigned[0].sql).toBe('SELECT 1;');
  });

  it('warns when a marker follows a compound routine with its final separator missing', () => {
    const imported = parseSqlExamSubmission(target(), [
      '-- Question A.1', 'CREATE PROCEDURE p() BEGIN', 'SELECT 1;', 'END', '-- Câu A.2', 'SELECT 2;',
    ].join('\n'), 'broken.sql');
    expect(imported.warnings.map(({ code }) => code)).toContain('unsafe');
    expect(imported.answers[0].status).toBe('unresolved');
    expect(imported.answers[1].status).toBe('unresolved');
  });
});

it('uses a leading MSSV header without treating it as SQL outside the questions', () => {
  const parsed = parseSqlExamSubmission(target(), '-- MSSV: 0007\r\n-- Question A.1\r\nSELECT 7;', 'draft.sql');
  expect(parsed.studentId).toBe('0007');
  expect(parsed.warnings).toEqual([]);
  expect(parsed.answers[0].sql).toBe('SELECT 7;');
});

it('preserves a lone carriage return at the end of a framed draft', () => {
  const session = createSqlMockExamSession(set, { mode: 'open_book', durationMinutes: 1, sessionId: 'test' });
  session.drafts[set.questions[0].id] = 'SELECT 1;\r';
  const { text, filename } = exportSqlExamSubmission(session, '0001');
  expect(parseSqlExamSubmission(target(), text, filename).answers[0].sql).toBe('SELECT 1;\r');
});
