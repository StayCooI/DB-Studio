import { useRef, useState } from 'react';
import {
  Database,
  Play,
  Table2,
  Upload,
} from 'lucide-react';
import type { SqlDemoQuestion, SqlDraft } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import {
  FeedbackMessage,
  QuestionNavigation,
  SourceLabel,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { MathText } from '@/components/ui/MathText';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { Tabs } from '@/components/ui/Tabs';

interface SqlWorkspaceProps {
  questions: SqlDemoQuestion[];
  activeQuestionId: string;
  onSelectQuestion: (id: string) => void;
  drafts: Record<string, SqlDraft>;
  onUpdateDraft: (draft: SqlDraft) => void;
}

function createDefaultSqlDraft(question: SqlDemoQuestion): SqlDraft {
  return {
    questionId: question.id,
    code: `-- Question ${question.questionDelimiterIndex}\n-- Viết truy vấn MySQL 8.4 tại đây\nSELECT `,
    checkedRubricIds: [],
    updatedAt: Date.now(),
  };
}

export function SqlWorkspace({
  questions,
  activeQuestionId,
  onSelectQuestion,
  drafts,
  onUpdateDraft,
}: SqlWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeIndex = Math.max(
    0,
    questions.findIndex((q) => q.id === activeQuestionId),
  );
  const question = questions[activeIndex] ?? questions[0];
  const draft = drafts[question.id] ?? createDefaultSqlDraft(question);

  const [selectedTableName, setSelectedTableName] = useState<string>(
    question.schema[0]?.name ?? '',
  );
  const [rightTab, setRightTab] = useState<'execution' | 'expected' | 'rubric'>('execution');

  const selectedTable =
    question.schema.find((t) => t.name === selectedTableName) ?? question.schema[0];

  const patchDraft = (patch: Partial<SqlDraft>) => {
    onUpdateDraft({
      ...draft,
      ...patch,
      updatedAt: Date.now(),
    });
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      patchDraft({
        code: content,
        uploadedFileName: file.name,
      });
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const toggleRubric = (rubricId: string) => {
    const exists = draft.checkedRubricIds.includes(rubricId);
    const next = exists
      ? draft.checkedRubricIds.filter((id) => id !== rubricId)
      : [...draft.checkedRubricIds, rubricId];
    patchDraft({ checkedRubricIds: next });
  };

  const navItems = questions.map((q) => ({
    id: q.id,
    shortLabel: `Q${q.questionDelimiterIndex}`,
    title: q.title,
  }));

  const leftPane = (
    <div className="workspace-pane">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
        <SourceLabel source={question.source} />
        <StatusIndicator tone="neutral" label={`MySQL ${question.mysqlVersion}`} dot={false} />
      </div>

      <div>
        <h2>
          Question {question.questionDelimiterIndex}: {question.title}
        </h2>
      </div>

      <MathText text={question.prompt} />

      <section aria-label="Trình khám phá lược đồ">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.55rem',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, fontSize: 'var(--text-sm)' }}>
            <Database size={15} />
            <span>Schema Explorer · {question.datasetName}</span>
          </div>
          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
            {question.schema.map((tbl) => (
              <Button
                key={tbl.name}
                variant={tbl.name === selectedTable?.name ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setSelectedTableName(tbl.name)}
              >
                <Table2 size={13} />
                <span className="font-mono">{tbl.name}</span>
              </Button>
            ))}
          </div>
        </div>

        {selectedTable && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Cột</th>
                    <th>Kiểu dữ liệu</th>
                    <th>Khóa / Tham chiếu</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedTable.columns.map((col) => (
                    <tr key={col.name}>
                      <td className="font-mono" style={{ fontWeight: 500 }}>
                        {col.name}
                      </td>
                      <td className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                        {col.type}
                      </td>
                      <td className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                        {col.key ? (
                          <StatusIndicator
                            tone={col.key === 'PK' ? 'info' : 'neutral'}
                            label={col.references ? `${col.key} → ${col.references}` : col.key}
                            dot={false}
                          />
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedTable.sampleRows.length > 0 && (
              <div>
                <div className="section-label">Dữ liệu mẫu bảng {selectedTable.name}</div>
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {selectedTable.columns.map((col) => (
                          <th key={col.name} className="font-mono">
                            {col.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {selectedTable.sampleRows.map((row, idx) => (
                        <tr key={idx}>
                          {selectedTable.columns.map((col) => (
                            <td key={col.name} className="font-mono">
                              {String(row[col.name] ?? 'NULL')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );

  const rightPane = (
    <div className="workspace-pane">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem',
        }}
      >
        <StatusIndicator tone="warning" label="Chưa kết nối MySQL (Chế độ không có SQL Grader)" />
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".sql,text/plain"
            onChange={handleFileUpload}
            style={{ display: 'none' }}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} />
            <span>Nạp file .sql</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled
            title="Cần backend Local MySQL Runner (Phase 3)"
          >
            <Play size={14} />
            <span>Chạy trên MySQL (Phase 3)</span>
          </Button>
        </div>
      </div>

      <div className="sql-editor-shell">
        <div className="sql-editor-bar">
          <span className="font-mono">
            SQL Editor Placeholder · Phase 1 (Monaco Editor sẽ thay thế ở Phase 3)
          </span>
          {draft.uploadedFileName && (
            <span className="font-mono" style={{ color: 'var(--accent)' }}>
              Đã nạp: {draft.uploadedFileName}
            </span>
          )}
        </div>
        <textarea
          aria-label="Trình soạn thảo SQL placeholder"
          className="sql-editor-textarea"
          spellCheck={false}
          value={draft.code}
          onChange={(e) => patchDraft({ code: e.target.value })}
        />
      </div>

      <Tabs
        ariaLabel="Kết quả và đối chiếu SQL"
        activeId={rightTab}
        onChange={setRightTab}
        items={[
          { id: 'execution', label: 'Kết quả thực thi' },
          { id: 'expected', label: 'Kết quả mong đợi' },
          { id: 'rubric', label: 'Tự kiểm tra & Mẫu' },
        ]}
      />

      {rightTab === 'execution' && (
        <FeedbackMessage tone="info">
          <strong>Chưa thực thi SQL trong Phase 1.</strong> Backend Fastify + MySQL 8.4 Sandbox sẽ
          được kết nối ở Phase 3. Trình soạn thảo phía trên vẫn lưu nháp tự động và đọc được file{' '}
          <code>.sql</code> cục bộ để bạn thử bố cục làm bài.
        </FeedbackMessage>
      )}

      {rightTab === 'expected' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            {question.expectedPreview.note}
          </div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  {question.expectedPreview.columns.map((c) => (
                    <th key={c} className="font-mono">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {question.expectedPreview.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="font-mono">
                        {cell === null ? 'NULL' : String(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {rightTab === 'rubric' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="section-block">
            <div className="section-label">Tiêu chí tự kiểm tra (Static Self-Check)</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {question.selfCheckRubric.map((item) => {
                const checked = draft.checkedRubricIds.includes(item.id);
                return (
                  <label
                    key={item.id}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', cursor: 'pointer', fontSize: 'var(--text-sm)' }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRubric(item.id)}
                      style={{ marginTop: 4 }}
                    />
                    <span>{item.criterion}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="section-block">
            <div className="section-label">Truy vấn tham chiếu MySQL 8.4 (chế độ tĩnh)</div>
            <pre
              className="font-mono"
              style={{
                margin: 0,
                padding: '0.75rem',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-code)',
                border: '1px solid var(--border-default)',
                overflowX: 'auto',
                lineHeight: 1.55,
              }}
            >
              {question.referenceSolution}
            </pre>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      className="workspace-mobile-stack"
      style={{ display: 'flex', flex: 1, minHeight: 0, width: '100%' }}
    >
      <QuestionNavigation
        items={navItems}
        activeId={question.id}
        onSelect={(id) => {
          onSelectQuestion(id);
          const nextQ = questions.find((q) => q.id === id);
          if (nextQ?.schema[0]) {
            setSelectedTableName(nextQ.schema[0].name);
          }
        }}
      />
      <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <ResizablePanels left={leftPane} right={rightPane} initialLeftPercent={45} />
      </div>
    </div>
  );
}
