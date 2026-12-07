import { useEffect, useRef, useState, type FormEvent } from 'react';
import { liveQuery } from 'dexie';
import { Download, Upload } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { SqlHighlighted } from '@/components/ui/CodeExample';
import { Dialog } from '@/components/ui/Overlay';
import { FeedbackMessage } from '@/components/ui/FeedbackAndNav';
import type { SqlExamSet } from '@/lib/sqlExamSets';
import { db } from '@/storage/db';
import { buildImportedExamSubmission, type ExamSubmission } from './examGrading';
import { SqlExamGradingPanel } from './SqlExamGradingPanel';
import type { SqlMockExamSession } from './sqlMockExam';
import {
  confirmSqlExamImport,
  exportSqlExamSubmission,
  getSqlExamSubmissionTarget,
  MAX_SQL_EXAM_IMPORT_BYTES,
  parseSqlExamSubmission,
  type SqlExamSubmission,
} from './sqlExamSubmission';

export function SqlExamExportControl({ session, examSet }: { session: SqlMockExamSession; examSet?: SqlExamSet }) {
  const [open, setOpen] = useState(false);
  const [studentId, setStudentId] = useState('');
  const [fileName, setFileName] = useState('');

  const download = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const file = exportSqlExamSubmission(session, studentId, examSet?.questions);
    const url = URL.createObjectURL(new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file.filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFileName(file.filename);
  };

  return <>
    <Button size="sm" onClick={() => { setFileName(''); setOpen(true); }}><Download size={15} /> Xuất MSSV.sql</Button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Xuất bài làm SQL"
      description={session.snapshot.title}
      footer={<Button variant="primary" type="submit" form="sql-exam-export"><Download size={15} /> Tải file SQL</Button>}>
      <form id="sql-exam-export" className="sql-exam-file__form" onSubmit={download}>
        <label className="sql-mock-exam__field">
          Mã số sinh viên
          <input value={studentId} onChange={(event) => { setStudentId(event.target.value); setFileName(''); }}
            inputMode="numeric" pattern="[0-9]+" required placeholder="Ví dụ 00000001" />
          <small>File UTF-8 bao gồm toàn bộ câu hỏi theo thứ tự của phiên thi.</small>
        </label>
        {fileName && <FeedbackMessage tone="success">Đã yêu cầu tải {fileName}.</FeedbackMessage>}
      </form>
    </Dialog>
  </>;
}

export function SqlExamImportControl({ examSets, defaultExamSetId, allowGrading, onOpenPattern }: {
  examSets: readonly SqlExamSet[];
  defaultExamSetId?: string;
  allowGrading: boolean;
  onOpenPattern?: (patternId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [examSetId, setExamSetId] = useState('');
  const [fileName, setFileName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [submission, setSubmission] = useState<SqlExamSubmission | null>(null);
  const [originalSql, setOriginalSql] = useState('');
  const [saving, setSaving] = useState(false);
  const [stored, setStored] = useState<ExamSubmission[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const selected = stored.find(({ submissionId }) => submissionId === selectedId);
  const visiblePreview = selected?.imported?.preview ?? submission;
  const latestRead = useRef(0);

  useEffect(() => {
    if (!open) return;
    const subscription = liveQuery(() => db.sqlExamSubmissions.where('source').equals('imported_sql').sortBy('submittedAt'))
      .subscribe({
        next: (items) => setStored(items.reverse()),
        error: () => setError('Không đọc được bài nhập đã lưu.'),
      });
    return () => subscription.unsubscribe();
  }, [open]);
  const examSet = examSets.find(({ id }) => id === (examSetId || defaultExamSetId)) ?? examSets[0];

  const resetPreview = () => {
    latestRead.current += 1;
    setLoading(false);
    setError('');
    setFileName('');
    setSubmission(null);
    setOriginalSql('');
    setSelectedId('');
  };

  const openFile = async (file?: File) => {
    resetPreview();
    if (!file || !examSet) return;
    setFileName(file.name);
    if (!/\.sql$/i.test(file.name)) {
      setError('Hãy chọn file có phần mở rộng .sql.');
      return;
    }
    if (file.size > MAX_SQL_EXAM_IMPORT_BYTES) {
      setError('File SQL vượt quá giới hạn 1 MiB.');
      return;
    }
    const readId = latestRead.current;
    setLoading(true);
    try {
      const buffer = await file.arrayBuffer();
      if (readId !== latestRead.current) return;
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
      if (text.includes('\0')) {
        setError('File SQL chứa ký tự NUL. Hãy chọn file văn bản UTF-8.');
        return;
      }
      const target = getSqlExamSubmissionTarget(examSet.id, examSet.title, examSet.questions);
      setOriginalSql(text);
      setSubmission(parseSqlExamSubmission(target, text, file.name));
    } catch {
      if (readId === latestRead.current) setError('Không đọc được file SQL UTF-8.');
    } finally {
      if (readId === latestRead.current) setLoading(false);
    }
  };

  const canConfirm = submission?.status === 'preview'
    && submission.answers.some(({ marker }) => marker !== null)
    && !submission.warnings.some(({ code }) => code === 'exam_mismatch' || code === 'invalid_frame');

  const confirmImport = async () => {
    if (!submission || !examSet || !canConfirm || saving) return;
    setSaving(true);
    setError('');
    try {
      const next = buildImportedExamSubmission(confirmSqlExamImport(submission), examSet, originalSql);
      try {
        await db.sqlExamSubmissions.add(next);
      } catch {
        throw new Error('Không thể lưu bài nhập vào trình duyệt. Bản xem trước vẫn còn để thử lại.');
      }
      setStored((items) => items.some(({ submissionId }) => submissionId === next.submissionId) ? items : [next, ...items]);
      setSelectedId(next.submissionId);
      setSubmission(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể lưu bài nhập.');
    } finally {
      setSaving(false);
    }
  };

  return <>
    <Button size="sm" disabled={!examSet} onClick={() => setOpen(true)}><Upload size={15} /> Nhập bài SQL</Button>
    <Dialog wide open={open} onClose={() => setOpen(false)} title="Nhập bài làm SQL"
      description="Chọn bộ đề, kiểm tra ánh xạ rồi xác nhận để lưu bài nhập trong trình duyệt."
      footer={canConfirm && submission
        ? <Button variant="primary" disabled={saving} onClick={() => void confirmImport()}>{saving ? 'Đang lưu…' : 'Xác nhận các câu đã ánh xạ'}</Button>
        : undefined}>
      <div className="sql-exam-file__form">
        {stored.length > 0 && <label className="sql-mock-exam__field">
          Bài nhập đã lưu
          <select value={selectedId} disabled={saving} onChange={(event) => {
            const id = event.target.value;
            const item = stored.find(({ submissionId }) => submissionId === id);
            resetPreview();
            setSelectedId(id);
            if (item) setExamSetId(item.examSetId);
          }}>
            <option value="">Chọn bài đã lưu</option>
            {stored.map((item) => <option key={item.submissionId} value={item.submissionId}>
              {item.imported?.preview.fileName} · {item.title} · {new Date(item.submittedAt).toLocaleString('vi-VN')}
            </option>)}
          </select>
        </label>}
        <label className="sql-mock-exam__field">
          Bộ đề cho file nhập
          <select disabled={saving} value={examSet?.id ?? ''} onChange={(event) => { setExamSetId(event.target.value); resetPreview(); }}>
            {examSets.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
        <label className="sql-mock-exam__field">
          File SQL
          <input key={examSet?.id} type="file" accept=".sql" disabled={!examSet || saving}
            onClick={(event) => { event.currentTarget.value = ''; }}
            onChange={(event) => { void openFile(event.currentTarget.files?.[0]); }} />
        </label>
        {fileName && <p className="sql-exam-file__caption">File <strong>{fileName}</strong> · Bộ đề <strong>{submission?.examTitle ?? examSet?.title}</strong></p>}
        {loading && <FeedbackMessage tone="info">Đang đọc file SQL.</FeedbackMessage>}
        {error && <FeedbackMessage tone="warning">{error}</FeedbackMessage>}
        {selected && allowGrading && <SqlExamGradingPanel key={selected.submissionId} submissionId={selected.submissionId} onOpenPattern={onOpenPattern} />}
        {selected && !allowGrading && <p>Có thể chấm bài nhập sau khi phiên thi hiện tại đã khóa.</p>}
        {visiblePreview && <SqlExamImportPreview submission={visiblePreview} />}
      </div>
    </Dialog>
  </>;
}

function SqlExamImportPreview({ submission }: { submission: SqlExamSubmission }) {
  const mapped = submission.answers.filter(({ status }) => status === 'mapped').length;
  const missing = submission.answers.filter(({ status }) => status === 'missing').length;
  const unresolved = submission.answers.length - mapped - missing;
  return <section className="sql-exam-file__preview" aria-label="Xem trước ánh xạ">
    <h4>Ánh xạ câu hỏi</h4>
    <p className="sql-exam-file__caption">
      {submission.studentId && <>MSSV <strong>{submission.studentId}</strong> · </>}
      {mapped} có bài làm · {missing} thiếu bài làm · {unresolved} chưa ánh xạ
    </p>
    {submission.status === 'confirmed' && (
      <FeedbackMessage tone="success">Đã lưu bài nhập và ánh xạ.</FeedbackMessage>
    )}
    {submission.warnings.length > 0 && (
      <FeedbackMessage tone="warning">
        <strong>Cảnh báo khi đọc file</strong>
        <ul>{submission.warnings.map(({ line, message }, index) => <li key={index}>{line ? `Dòng ${line} · ` : ''}{message}</li>)}</ul>
      </FeedbackMessage>
    )}
    {submission.unassigned.length > 0 && <div className="sql-exam-file__sections">
      <h4>Đoạn chưa ánh xạ</h4>
      {submission.unassigned.map(({ marker, line, sql }, index) => <details key={index}>
        <summary><strong>{marker ? `Marker ${marker}` : 'Nội dung ngoài câu hỏi'}</strong><span>Dòng {line}</span></summary>
        <pre className="font-mono">{sql ? <SqlHighlighted value={sql} /> : '(Trống)'}</pre>
      </details>)}
    </div>}
    <div className="sql-exam-file__sections">
      {submission.answers.map(({ questionId, label, sql, status, marker }) => (
        <details key={questionId}>
          <summary>
            <strong>Câu {label}</strong>
            <span>{status === 'mapped' ? 'Đã nhận diện' : status === 'missing' ? 'Thiếu bài làm' : 'Cần rà soát'}</span>
          </summary>
          {marker && <p className="sql-exam-file__caption">Marker {marker} · Mã câu <code>{questionId}</code></p>}
          {sql.trim() && <pre className="font-mono"><SqlHighlighted value={sql} /></pre>}
          {!sql.trim() && <p className="sql-exam-file__caption">{status === 'unresolved' ? 'Xem các đoạn chưa ánh xạ.' : 'Chưa có nội dung SQL.'}</p>}
        </details>
      ))}
    </div>
  </section>;
}
