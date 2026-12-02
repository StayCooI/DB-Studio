import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { SyncConflict } from '@shared/localDataContract';
import { Button } from '@/components/ui/Button';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { Dialog } from '@/components/ui/Overlay';

interface SyncConflictDialogProps {
  open: boolean;
  onClose: () => void;
  conflicts: SyncConflict[];
  onResolve: (conflictId: string, choice: 'server' | 'local' | 'merge') => Promise<void>;
}

function summarizePayload(payload: unknown): string {
  if (payload === null || payload === undefined) {
    return '(Trống / không tồn tại trên máy)';
  }
  if (typeof payload !== 'object') {
    return String(payload);
  }
  const obj = payload as Record<string, unknown>;
  if ('answerInput' in obj && 'questionId' in obj && 'status' in obj) {
    return `Lần chấm câu ${String(obj.questionId)} · ${String(obj.status)}`;
  }
  if ('answerInput' in obj) {
    const ans = String(obj.answerInput ?? '').trim() || '(Trống)';
    const mark = obj.bookmarked ? ' · Đã đánh dấu' : '';
    const updated = typeof obj.updatedAt === 'number'
      ? new Date(obj.updatedAt).toLocaleTimeString('vi-VN')
      : '';
    return `Đáp án: "${ans}"${mark}${updated ? ` · ${updated}` : ''}`;
  }
  if ('code' in obj) {
    return `SQL (${String(obj.code ?? '').length} ký tự)`;
  }
  if ('personalNote' in obj) {
    return `Ghi chú: "${String(obj.personalNote ?? '')}" · Trạng thái: ${String(obj.reviewStatus ?? '')}`;
  }
  if ('markedReadAt' in obj) {
    return obj.markedReadAt ? 'Đã đánh dấu đọc xong' : 'Chưa đánh dấu đọc xong';
  }
  if ('examTitle' in obj) {
    return `Thi thử "${String(obj.examTitle ?? '')}" · ${String(obj.status ?? '')}`;
  }
  if ('value' in obj && 'key' in obj) {
    return `${String(obj.key)} = ${JSON.stringify(obj.value)}`;
  }
  return JSON.stringify(payload);
}

export function SyncConflictDialog({
  open,
  onClose,
  conflicts,
  onResolve,
}: SyncConflictDialogProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleAction = async (
    conflictId: string,
    choice: 'server' | 'local' | 'merge',
  ) => {
    setBusyId(conflictId);
    setErrorMsg(null);
    try {
      await onResolve(conflictId, choice);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể xử lý xung đột lúc này.',
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Xử lý xung đột dữ liệu giữa các trình duyệt"
      description="Một số mục đã thay đổi đồng thời ở trình duyệt khác trên cùng máy. Chọn phiên bản muốn giữ để không ghi đè ngoài ý muốn."
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          Đóng
        </Button>
      }
    >
      <div style={{ display: 'grid', gap: '0.85rem' }}>
        {errorMsg && <FeedbackMessage tone="error">{errorMsg}</FeedbackMessage>}
        {conflicts.length === 0 ? (
          <FeedbackMessage tone="success">
            Tất cả xung đột đã được xử lý xong.
          </FeedbackMessage>
        ) : (
          conflicts.map((c) => {
            const isStaleEpoch = c.kind === 'stale_dataset_epoch';
            const supportsMerge =
              !isStaleEpoch &&
              Boolean(c.serverPayload) &&
              (c.entityType === 'theoryDraft' || c.entityType === 'mistakeMeta');
            const isBusy = busyId === c.conflictId;
            return (
              <div
                key={c.conflictId}
                style={{
                  padding: '0.75rem',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-default)',
                  backgroundColor: 'var(--bg-canvas)',
                  display: 'grid',
                  gap: '0.55rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <strong style={{ fontSize: 'var(--text-sm)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <AlertTriangle size={14} />
                    <span>{c.label}</span>
                  </strong>
                  <StatusIndicator
                    tone="warning"
                    label={
                      isStaleEpoch
                        ? 'Dữ liệu đã đặt lại / thay thế (epoch cũ)'
                        : `Revision máy: v${c.actualRevision} (của bạn: v${c.expectedRevision})`
                    }
                    dot={false}
                  />
                </div>

                <div style={{ fontSize: 'var(--text-xs)', display: 'grid', gap: '0.3rem' }}>
                  <div>
                    <strong>{isStaleEpoch ? 'Trạng thái hiện tại trên máy (SQLite mới):' : 'Bản đang lưu trên máy (SQLite):'}</strong>{' '}
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {summarizePayload(c.serverPayload)}
                    </span>
                  </div>
                  <div>
                    <strong>{isStaleEpoch ? 'Thay đổi cũ chưa lưu trước khi đặt lại:' : 'Bản bạn vừa sửa trên trình duyệt này:'}</strong>{' '}
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {summarizePayload(c.localPayload)}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleAction(c.conflictId, 'server')}
                  >
                    {isStaleEpoch ? 'Bỏ thay đổi cũ (giữ DB mới)' : 'Giữ bản trên máy'}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleAction(c.conflictId, 'local')}
                  >
                    {isStaleEpoch ? 'Áp dụng vào dữ liệu mới' : 'Dùng bản đang sửa'}
                  </Button>
                  {supportsMerge && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => handleAction(c.conflictId, 'merge')}
                    >
                      Gộp cả hai
                    </Button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </Dialog>
  );
}
