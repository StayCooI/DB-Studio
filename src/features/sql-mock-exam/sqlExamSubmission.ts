import type { SqlDemoQuestion } from '@/types/spec';
import type { SqlMockExamQuestionSnapshot, SqlMockExamSession } from './sqlMockExam';
import { splitSqlStatements } from '../../../server/src/sql/sqlSplitter';
import { scanSqlExamMarkers } from './sqlExamMarkerScanner';

type CatalogQuestion = Pick<SqlDemoQuestion, 'id' | 'datasetId' | 'questionDelimiterIndex' | 'section' | 'source'>;
type QuestionMetadata = Pick<SqlMockExamQuestionSnapshot, 'id' | 'datasetId' | 'sourceQuestionNumber' | 'questionDelimiterIndex'>
  & { section?: string | null; source?: CatalogQuestion['source'] };

interface SubmissionQuestion {
  questionId: string;
  datasetId: string | null;
  label: string;
  questionDelimiterIndex: number;
}

export interface SqlExamSubmissionTarget {
  examSetId: string;
  title: string;
  questions: SubmissionQuestion[];
}

interface SubmissionAnswer extends SubmissionQuestion {
  marker: string | null;
  sql: string;
  inheritedDelimiter?: string;
  status: 'missing' | 'mapped' | 'unresolved';
}

type WarningCode = 'empty' | 'unassigned' | 'unknown' | 'duplicate' | 'ambiguous' | 'unsafe' | 'invalid_frame' | 'exam_mismatch';

interface ParseWarning {
  code: WarningCode;
  message: string;
  line?: number;
}

interface SqlSection {
  marker: string | null;
  line: number;
  sql: string;
  inheritedDelimiter?: string;
  unsafe?: boolean;
}

export interface SqlExamSubmission {
  examSetId: string;
  examTitle: string;
  fileName: string;
  studentId: string | null;
  status: 'preview' | 'confirmed';
  answers: SubmissionAnswer[];
  warnings: ParseWarning[];
  unassigned: SqlSection[];
}

export const MAX_SQL_EXAM_IMPORT_BYTES = 1024 * 1024;

export function buildSqlExamExecutionScript(answer: Pick<SubmissionAnswer, 'sql' | 'inheritedDelimiter'>): string {
  return answer.inheritedDelimiter ? `DELIMITER ${answer.inheritedDelimiter}\n${answer.sql}` : answer.sql;
}

function getInheritedDelimiter(sql: string, delimiter: string): string | undefined {
  if (delimiter === ';') return;
  const scoped = splitSqlStatements(buildSqlExamExecutionScript({ sql, inheritedDelimiter: delimiter }));
  if (!scoped.ok) return;
  const standalone = splitSqlStatements(sql);
  if (!standalone.ok || standalone.statements.length !== scoped.statements.length
    || scoped.statements.some((statement, index) => statement.sql !== standalone.statements[index].sql)) {
    return delimiter;
  }
}

const FILE_HEADER = '-- DB Studio SQL Exam v1 ';
const ANSWER_HEADER = '-- DB Studio Answer ';
const ANSWER_END = '\n-- DB Studio End Answer\n';
const STUDENT_ID = /^\d+$/;
const STUDENT_HEADER = /^[\t ]*--[\t ]+MSSV:[\t ]*(\d+)[\t ]*(?:\r?\n|$)/i;
const LABEL = /^[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*$/u;
const normalizeLabel = (label: string) => label.normalize('NFC').toLocaleLowerCase('vi').replace(/^([a-z])\.(\d+)$/, '$1$2');

export function getSqlExamSubmissionTarget(
  examSetId: string,
  title: string,
  questions: readonly QuestionMetadata[],
  catalog: readonly CatalogQuestion[] = [],
): SqlExamSubmissionTarget {
  return {
    examSetId,
    title,
    questions: questions.map((question) => {
      const registered = catalog.find(({ id }) => id === question.id);
      const source = (question.sourceQuestionNumber === undefined
        ? question.source?.questionNumber ?? registered?.source?.questionNumber
        : question.sourceQuestionNumber)?.trim();
      const section = question.section?.trim();
      const label = source && LABEL.test(source) ? source
        : section && /^\p{L}+\.\d+$/u.test(section) ? section
          : question.questionDelimiterIndex > 0 ? String(question.questionDelimiterIndex) : question.id;
      return {
        questionId: question.id,
        datasetId: question.datasetId ?? registered?.datasetId ?? null,
        label,
        questionDelimiterIndex: question.questionDelimiterIndex,
      };
    }),
  };
}

export function exportSqlExamSubmission(
  session: SqlMockExamSession,
  studentId: string,
  catalog?: readonly CatalogQuestion[],
): { filename: string; text: string } {
  if (!STUDENT_ID.test(studentId)) throw new Error('MSSV phải gồm các chữ số.');
  const target = getSqlExamSubmissionTarget(session.examSetId, session.snapshot.title, session.snapshot.questions, catalog);
  const header = { examSetId: target.examSetId, title: target.title, semester: session.snapshot.semester, examCode: session.snapshot.examCode };
  const sections = target.questions.map(({ questionId, label }) => {
    const sql = session.drafts[questionId] ?? '';
    const unanswered = !sql.trim();
    const empty = unanswered ? '-- Chưa làm\n' : '';
    const frame = JSON.stringify({ questionId, length: sql.replaceAll('\r\n', '\n').length, unanswered });
    return `-- Question ${label}\n${ANSWER_HEADER}${frame}\n${empty}${sql}${ANSWER_END}`;
  });
  return { filename: `${studentId}.sql`, text: `${FILE_HEADER}${JSON.stringify(header)}\n-- MSSV: ${studentId}\n\n${sections.join('\n')}` };
}

function parseRecord(line: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(line);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // The caller reports malformed metadata in the import preview.
  }
  return {};
}

function getFrameEnd(text: string, start: number, length: unknown) {
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > text.length - start) return null;
  let end = start;
  for (let count = 0; count < length && end < text.length; count += 1) {
    end += text.startsWith('\r\n', end) ? 2 : 1;
  }
  const closingLine = /\r?\n-- DB Studio End Answer(?:\r?\n|$)/y;
  closingLine.lastIndex = end;
  let boundary = closingLine.exec(text);
  if (!boundary && length > 0 && text.slice(end - 2, end) === '\r\n') {
    // A draft ending in a lone CR shares a CRLF with the framing separator.
    end -= 1;
    closingLine.lastIndex = end;
    boundary = closingLine.exec(text);
  }
  return boundary ? { end, next: end + boundary[0].length } : null;
}

function parseFramedSections(text: string, submission: SqlExamSubmission): Map<string, SqlSection[]> {
  const sections = new Map<string, SqlSection[]>();
  const headerEnd = text.indexOf('\n');
  const header = parseRecord(text.slice(FILE_HEADER.length, headerEnd === -1 ? text.length : headerEnd));
  if (typeof header.examSetId !== 'string' || header.examSetId !== submission.examSetId) {
    submission.warnings.push(typeof header.examSetId === 'string'
      ? { code: 'exam_mismatch', message: `File ghi bộ đề ${header.examSetId}. Hãy chọn đúng bộ đề để ánh xạ.` }
      : { code: 'invalid_frame', message: 'Thông tin bộ đề trong đầu file không hợp lệ.' });
    submission.unassigned.push({ marker: null, line: 1, sql: text });
    return sections;
  }

  let cursor = headerEnd + 1;
  const studentLine = STUDENT_HEADER.exec(text.slice(cursor));
  if (studentLine) cursor += studentLine[0].length;
  let line = studentLine ? 3 : 2;
  while (cursor < text.length) {
    const whitespace = /^[\t \r\n]*/.exec(text.slice(cursor))![0];
    cursor += whitespace.length;
    line += whitespace.split('\n').length - 1;
    if (cursor === text.length) break;
    const marker = /^-- Question (.+)\r?\n/.exec(text.slice(cursor));
    const metadataOffset = cursor + (marker?.[0].length ?? 0);
    const metadataLine = text.indexOf('\n', metadataOffset);
    const metadata = metadataLine !== -1 && text.startsWith(ANSWER_HEADER, metadataOffset)
      ? parseRecord(text.slice(metadataOffset + ANSWER_HEADER.length, metadataLine)) : {};
    let start = metadataLine + 1;
    const emptyLine = /^-- Chưa làm\r?\n/.exec(text.slice(start));
    if (metadata.unanswered === true && emptyLine) start += emptyLine[0].length;
    const questionId = metadata.questionId;
    const framing = getFrameEnd(text, start, metadata.length);
    if (!marker || !LABEL.test(marker[1].trimEnd()) || typeof questionId !== 'string' || !framing) {
      submission.warnings.push({ code: 'invalid_frame', line, message: 'Không đọc được khung bài làm. Kiểm tra ranh giới và độ dài SQL trong file.' });
      submission.unassigned.push({ marker: marker?.[1].trimEnd() ?? null, line, sql: text.slice(cursor), unsafe: true });
      break;
    }
    const section = { marker: marker[1].trimEnd(), line, sql: text.slice(start, framing.end) };
    const answer = submission.answers.find((item) => item.questionId === questionId);
    if (answer) {
      if (normalizeLabel(answer.label) !== normalizeLabel(section.marker)) {
        answer.status = 'unresolved';
        submission.warnings.push({ code: 'ambiguous', line, message: `Marker “${section.marker}” không khớp mã câu ${questionId}.` });
      }
      sections.set(questionId, [...(sections.get(questionId) ?? []), section]);
    } else {
      submission.warnings.push({ code: 'unknown', line, message: `Không tìm thấy mã câu ${questionId} trong bộ đề.` });
      submission.unassigned.push(section);
    }
    line += text.slice(cursor, framing.next).split('\n').length - 1;
    cursor = framing.next;
  }
  return sections;
}

function parseExternalSections(text: string, submission: SqlExamSubmission): Map<string, SqlSection[]> {
  const aliases = new Map<string, Set<string>>();
  for (const question of submission.answers) {
    for (const alias of [question.label, question.questionId, question.questionDelimiterIndex > 0 ? String(question.questionDelimiterIndex) : '']) {
      if (!alias) continue;
      const label = normalizeLabel(alias);
      const ids = aliases.get(label) ?? new Set<string>();
      ids.add(question.questionId);
      aliases.set(label, ids);
    }
  }

  const matchMarker = (line: string) => {
    const comment = /^--\s+(.+?)\s*:?\s*$/u.exec(line.normalize('NFC'))?.[1];
    if (!comment) return;
    const prefix = /^(?:question|câu)\s+(.+)$/iu.exec(comment);
    const label = prefix?.[1] ?? comment;
    if (LABEL.test(label) && (prefix || aliases.has(normalizeLabel(label)) || /^(?:[a-z]|[a-z]*\.?\d+(?:\.\d+)*)$/i.test(label))) {
      return label;
    }
  };

  const { markers, unsafeLines } = scanSqlExamMarkers(text, matchMarker);
  const sections = new Map<string, SqlSection[]>();
  const studentLine = STUDENT_HEADER.exec(text)?.[0];
  const preamble = text.slice(studentLine?.length ?? 0, markers[0]?.offset).replace(/\r?\n$/, '');
  if (preamble.trim()) {
    const line = studentLine ? 2 : 1;
    submission.warnings.push({ code: 'unassigned', line, message: 'Có nội dung nằm ngoài các câu đã nhận diện.' });
    submission.unassigned.push({ marker: null, line, sql: preamble });
  }
  for (const line of unsafeLines) {
    submission.warnings.push({ code: 'unsafe', line, message: 'Ranh giới SQL chưa rõ. Kiểm tra dấu nháy, comment, DELIMITER hoặc phần kết thúc routine.' });
  }
  markers.forEach((marker, index) => {
    const next = markers[index + 1];
    const body = text.slice(marker.nextOffset, next?.offset);
    const sql = next ? body.replace(/\r?\n$/, '') : body;
    const inheritedDelimiter = getInheritedDelimiter(sql, marker.delimiter);
    const section = {
      ...(inheritedDelimiter ? { inheritedDelimiter } : {}),
      marker: marker.marker,
      line: marker.line,
      sql,
      unsafe: marker.unsafe || Boolean(next?.unsafe) || unsafeLines.some((line) => line > marker.line && (!next || line < next.line)),
    };
    if (marker.unsafe) {
      submission.warnings.push({ code: 'unsafe', line: marker.line, message: `Marker “${marker.marker}” xuất hiện trước khi câu lệnh kết thúc. Hãy kiểm tra ranh giới.` });
    }
    const ids = aliases.get(normalizeLabel(marker.marker));
    if (!ids?.size) {
      submission.warnings.push({ code: 'unknown', line: marker.line, message: `Marker “${marker.marker}” không thuộc bộ đề đã chọn.` });
      submission.unassigned.push(section);
    } else if (ids.size > 1) {
      submission.warnings.push({ code: 'ambiguous', line: marker.line, message: `Marker “${marker.marker}” khớp nhiều câu. Hãy dùng mã câu đầy đủ.` });
      submission.unassigned.push(section);
      for (const answer of submission.answers) if (ids.has(answer.questionId)) answer.status = 'unresolved';
    } else {
      const [id] = ids;
      sections.set(id, [...(sections.get(id) ?? []), section]);
    }
  });
  if (!markers.length) submission.warnings.push({ code: 'empty', message: 'Chưa nhận diện được marker câu hỏi nào.' });
  return sections;
}

export function parseSqlExamSubmission(target: SqlExamSubmissionTarget, source: string, fileName: string): SqlExamSubmission {
  const text = source.replace(/^\uFEFF/, '');
  const framed = text.startsWith(FILE_HEADER);
  const studentIdLine = STUDENT_HEADER.exec(framed ? text.slice(text.indexOf('\n') + 1) : text)?.[1];
  const submission: SqlExamSubmission = {
    examSetId: target.examSetId,
    examTitle: target.title,
    fileName,
    studentId: studentIdLine ?? /^(\d+)\.sql$/i.exec(fileName)?.[1] ?? null,
    status: 'preview',
    answers: target.questions.map((question) => ({ ...question, marker: null, sql: '', status: 'missing' })),
    warnings: [],
    unassigned: [],
  };
  const sections = framed
    ? parseFramedSections(text, submission)
    : parseExternalSections(text, submission);

  for (const answer of submission.answers) {
    const matches = sections.get(answer.questionId) ?? [];
    if (!matches.length) continue;
    if (matches.length > 1) {
      submission.warnings.push({ code: 'duplicate', line: matches[1].line, message: `Câu ${answer.label} có nhiều marker. Hãy giữ một marker duy nhất.` });
    }
    if (answer.status === 'unresolved' || matches.length > 1 || matches[0].unsafe) {
      answer.status = 'unresolved';
      submission.unassigned.push(...matches);
    } else {
      answer.sql = matches[0].sql;
      if (matches[0].inheritedDelimiter) answer.inheritedDelimiter = matches[0].inheritedDelimiter;
      answer.marker = matches[0].marker;
      answer.status = answer.sql.trim() ? 'mapped' : 'missing';
    }
  }
  submission.unassigned.sort((left, right) => left.line - right.line);
  submission.warnings.sort((left, right) => (left.line ?? Infinity) - (right.line ?? Infinity));
  return submission;
}

export function confirmSqlExamImport(submission: SqlExamSubmission): SqlExamSubmission {
  return { ...submission, status: 'confirmed' };
}
