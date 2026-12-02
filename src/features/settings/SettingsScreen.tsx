import { useState } from 'react';
import { Moon, RotateCcw, Sun } from 'lucide-react';
import type { ExamDatesConfig, ThemeMode } from '@/types/spec';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { DEFAULT_EXAM_DATES } from '@/storage/db';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/FormControls';
import { FeedbackMessage } from '@/components/ui/FeedbackAndNav';
import { Dialog } from '@/components/ui/Overlay';

interface SettingsScreenProps {
  theme: ThemeMode;
  onSetTheme: (theme: ThemeMode) => void;
  examDates: ExamDatesConfig;
  onUpdateExamDates: (next: ExamDatesConfig) => void;
  onResetAllData: () => Promise<void>;
}

export function SettingsScreen({
  theme,
  onSetTheme,
  examDates,
  onUpdateExamDates,
  onResetAllData,
}: SettingsScreenProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetDone, setResetDone] = useState(false);

  const handleConfirmReset = async () => {
    await onResetAllData();
    setConfirmOpen(false);
    setResetDone(true);
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Cài đặt</h1>
          <p className="page-subtitle">
            Quản lý giao diện hiển thị, mốc ngày thi và bộ nhớ cục bộ IndexedDB.
          </p>
        </div>
      </div>

      <div style={{ display: 'grid', gap: '1.25rem', maxWidth: 680 }}>
        <section className="section-block">
          <div className="section-label">Giao diện (Design System)</div>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <Button
              variant={theme === 'ivory' ? 'primary' : 'secondary'}
              onClick={() => onSetTheme('ivory')}
            >
              <Sun size={15} />
              <span>Ivory Studio (Sáng)</span>
            </Button>
            <Button
              variant={theme === 'obsidian' ? 'primary' : 'secondary'}
              onClick={() => onSetTheme('obsidian')}
            >
              <Moon size={15} />
              <span>Obsidian Lab (Tối)</span>
            </Button>
          </div>
        </section>

        <section className="section-block" style={{ display: 'grid', gap: '0.85rem' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem',
            }}
          >
            <div className="section-label" style={{ marginBottom: 0 }}>
              Ngày thi cho bộ đếm Lộ trình
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onUpdateExamDates(DEFAULT_EXAM_DATES)}
            >
              Khôi phục mặc định
            </Button>
          </div>

          {EXAM_MILESTONES.map((m) => (
            <Input
              key={m.id}
              id={`settings-date-${m.id}`}
              type="date"
              label={m.label}
              value={examDates[m.id]}
              onChange={(e) =>
                onUpdateExamDates({
                  ...examDates,
                  [m.id]: e.target.value,
                })
              }
            />
          ))}
        </section>

        <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
          <div className="section-label" style={{ marginBottom: 0 }}>
            Dữ liệu cục bộ (IndexedDB)
          </div>
          <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
            Toàn bộ bài nháp, gợi ý đã mở, đánh dấu ôn lại và cấu hình ngày thi được lưu trực
            tiếp trên trình duyệt của bạn, không gửi lên máy chủ.
          </p>
          <div>
            <Button variant="danger" size="sm" onClick={() => setConfirmOpen(true)}>
              <RotateCcw size={14} />
              <span>Xóa toàn bộ bài nháp & đặt lại cài đặt</span>
            </Button>
          </div>
          {resetDone && (
            <FeedbackMessage tone="success">
              Đã xóa dữ liệu cục bộ và khôi phục trạng thái mặc định.
            </FeedbackMessage>
          )}
        </section>
      </div>

      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Xác nhận đặt lại dữ liệu cục bộ"
        description="Thao tác này sẽ xóa toàn bộ bài nháp, vùng nháp và ngày thi bạn đã chỉnh."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmOpen(false)}>
              Hủy
            </Button>
            <Button variant="danger" size="sm" onClick={handleConfirmReset}>
              Xác nhận xóa
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
          Ngân hàng câu hỏi và bài học gốc vẫn được giữ nguyên, chỉ lịch sử làm bài, Sổ tay lỗi sai,
          phiên thi thử và cài đặt cá nhân trong IndexedDB bị xóa.
        </p>
      </Dialog>
    </div>
  );
}
