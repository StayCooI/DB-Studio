import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
  Upload,
} from 'lucide-react';
import {
  MAX_BACKUP_BYTES,
  type BackupExportResponse,
  type BackupImportResponse,
  type BackupPreviewResponse,
  type UpdateCheckResult,
} from '@shared/localDataContract';
import { resolvePlatformTarget } from '@shared/updateChecker';
import { RELEASE_PROFILE } from '@/config/releaseProfile';
import type { ExamDatesConfig, ThemeMode } from '@/types/spec';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { DEFAULT_EXAM_DATES } from '@/storage/db';
import type { DestructiveActionOptions, PersistentStorageSnapshot } from '@/storage/syncManager';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/FormControls';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { Dialog } from '@/components/ui/Overlay';

interface SettingsScreenProps {
  theme: ThemeMode;
  onSetTheme: (theme: ThemeMode) => void;
  examDates: ExamDatesConfig;
  onUpdateExamDates: (next: ExamDatesConfig) => void;
  onResetAllData: (options?: DestructiveActionOptions) => Promise<void>;
  storageState: PersistentStorageSnapshot;
  onExportBackup: () => Promise<BackupExportResponse>;
  onPreviewBackup: (envelope: unknown) => Promise<BackupPreviewResponse>;
  onImportBackup: (
    envelope: unknown,
    mode: 'merge' | 'replace',
    confirmReplace: boolean,
    options?: DestructiveActionOptions,
  ) => Promise<BackupImportResponse>;
  onOpenConflicts?: () => void;
  examLocked?: boolean;
  updateCheckResult?: UpdateCheckResult | null;
  checkingUpdates?: boolean;
  autoCheckUpdates?: boolean;
  onCheckForUpdates?: () => Promise<UpdateCheckResult>;
  onToggleAutoCheckUpdates?: (enabled: boolean) => void;
}

function formatDateTimeVi(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return 'Chưa ghi nhận';
  return new Date(ms).toLocaleString('vi-VN');
}

function getStorageStatusUi(state: PersistentStorageSnapshot): {
  label: string;
  tone: 'success' | 'info' | 'warning' | 'error' | 'neutral';
} {
  switch (state.syncStatus) {
    case 'saved':
      return { label: 'Đã lưu trên máy (SQLite)', tone: 'success' };
    case 'saving':
      return { label: 'Đang lưu xuống máy...', tone: 'info' };
    case 'pending':
      return { label: `Đang chờ lưu (${state.pendingCount})`, tone: 'warning' };
    case 'offline':
      return { label: 'Không thể kết nối dịch vụ lưu trữ', tone: 'error' };
    case 'conflict':
      return { label: `Có xung đột cần xử lý (${state.conflicts.length})`, tone: 'warning' };
    case 'schema_unsupported':
      return { label: 'Database mới hơn phiên bản ứng dụng', tone: 'error' };
    default:
      return { label: 'Đang kiểm tra kho dữ liệu...', tone: 'neutral' };
  }
}

export function SettingsScreen({
  theme,
  onSetTheme,
  examDates,
  onUpdateExamDates,
  onResetAllData,
  storageState,
  onExportBackup,
  onPreviewBackup,
  onImportBackup,
  onOpenConflicts,
  examLocked = false,
  updateCheckResult = null,
  checkingUpdates = false,
  autoCheckUpdates = false,
  onCheckForUpdates,
  onToggleAutoCheckUpdates,
}: SettingsScreenProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [busyAction, setBusyAction] = useState<'export' | 'preview' | 'import' | 'reset' | null>(null);
  const [storageFeedback, setStorageFeedback] = useState<{
    tone: 'success' | 'error' | 'warning' | 'info';
    text: string;
  } | null>(null);

  const [importCandidate, setImportCandidate] = useState<{
    fileName: string;
    envelope: unknown;
    preview: BackupPreviewResponse;
  } | null>(null);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [confirmReplaceChecked, setConfirmReplaceChecked] = useState(false);
  const [confirmDiscardReset, setConfirmDiscardReset] = useState(false);
  const [confirmDiscardReplace, setConfirmDiscardReplace] = useState(false);

  const hasPendingOrConflicts =
    storageState.pendingCount > 0 || storageState.conflicts.length > 0;
  const statusUi = getStorageStatusUi(storageState);
  const targetInfo = resolvePlatformTarget(
    storageState.runtimePlatform ?? 'unknown',
    storageState.runtimeArch ?? 'unknown',
  );

  const handleConfirmReset = async () => {
    if (hasPendingOrConflicts && !confirmDiscardReset) return;
    setBusyAction('reset');
    setResetDone(false);
    setStorageFeedback(null);
    try {
      await onResetAllData({
        discardPending: hasPendingOrConflicts && confirmDiscardReset,
      });
      setConfirmOpen(false);
      setConfirmDiscardReset(false);
      setResetDone(true);
      setStorageFeedback({
        tone: 'success',
        text: 'Đã tạo bản sao lưu tự động (pre-reset) trong backups/ và đặt lại dữ liệu học tập.',
      });
    } catch (err) {
      setConfirmOpen(false);
      setStorageFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể đặt lại dữ liệu lúc này.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportClick = async () => {
    setBusyAction('export');
    setStorageFeedback(null);
    try {
      const res = await onExportBackup();
      const jsonText = JSON.stringify(res.envelope, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = res.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setStorageFeedback({
        tone: 'success',
        text: `Đã xuất tệp sao lưu "${res.fileName}" (${res.envelope.recordSummary.theoryDraftsCount} bài nháp, ${res.envelope.recordSummary.mockExamSessionsCount} phiên thi, ${res.envelope.recordSummary.mistakeRecordsCount} mục lỗi sai).`,
      });
    } catch (err) {
      setStorageFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể xuất bản sao lưu.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setStorageFeedback(null);
    if (file.size > MAX_BACKUP_BYTES) {
      setStorageFeedback({
        tone: 'error',
        text: `Tệp sao lưu quá lớn (${Math.round(file.size / 1024 / 1024)} MB). Giới hạn tối đa là ${Math.round(MAX_BACKUP_BYTES / 1024 / 1024)} MB.`,
      });
      return;
    }

    setBusyAction('preview');
    try {
      const rawText = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new Error('Tệp .dbstudio không đúng định dạng JSON hợp lệ.');
      }

      const preview = await onPreviewBackup(parsed);
      setImportMode('merge');
      setConfirmReplaceChecked(false);
      setConfirmDiscardReplace(false);
      setImportCandidate({
        fileName: file.name,
        envelope: parsed,
        preview,
      });
    } catch (err) {
      setStorageFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Tệp sao lưu không hợp lệ.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmImport = async () => {
    if (!importCandidate) return;
    if (importMode === 'replace' && (!confirmReplaceChecked || (hasPendingOrConflicts && !confirmDiscardReplace))) {
      return;
    }

    setBusyAction('import');
    setStorageFeedback(null);
    try {
      const res = await onImportBackup(
        importCandidate.envelope,
        importMode,
        importMode === 'replace' && confirmReplaceChecked,
        {
          discardPending:
            importMode === 'replace' && hasPendingOrConflicts && confirmDiscardReplace,
        },
      );
      setImportCandidate(null);
      setStorageFeedback({
        tone: 'success',
        text: `Đã nhập sao lưu (${res.mode === 'merge' ? 'gộp an toàn' : 'thay thế toàn bộ'}): thêm ${
          (res.counts.inserted.theoryDrafts ?? 0) +
          (res.counts.inserted.mockExamSessions ?? 0) +
          (res.counts.inserted.mistakeRecords ?? 0) +
          (res.counts.inserted.lessonProgress ?? 0)
        } mục mới, cập nhật ${
          (res.counts.updated.theoryDrafts ?? 0) +
          (res.counts.updated.mistakeRecords ?? 0) +
          (res.counts.updated.lessonProgress ?? 0)
        } mục${
          res.preservedUnknownIdsCount > 0
            ? `, bảo toàn ${res.preservedUnknownIdsCount} ID từ phiên bản khác`
            : ''
        }.`,
      });
    } catch (err) {
      setStorageFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Nhập bản sao lưu thất bại.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const isServiceConnected =
    storageState.syncStatus !== 'offline' && storageState.syncStatus !== 'schema_unsupported';

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Cài đặt</h1>
          <p className="page-subtitle">
            Quản lý giao diện hiển thị, mốc ngày thi, cập nhật phiên bản và dữ liệu học tập lâu dài
            trên máy.
          </p>
        </div>
        <span
          data-testid="settings-edition-badge"
          className="font-mono"
          style={{
            fontSize: 'var(--text-xs)',
            color: 'var(--text-secondary)',
            padding: '0.3rem 0.65rem',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          {RELEASE_PROFILE.editionName} · v{RELEASE_PROFILE.version}
        </span>
      </div>

      <div style={{ display: 'grid', gap: '1.25rem', maxWidth: 740 }}>
        <section
          id="settings-version-updates"
          className="section-block"
          style={{ display: 'grid', gap: '0.75rem' }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.6rem',
              flexWrap: 'wrap',
            }}
          >
            <div>
              <div className="section-label" style={{ marginBottom: 4 }}>
                Phiên bản & Kiểm tra cập nhật
              </div>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)', fontWeight: 500 }}>
                {RELEASE_PROFILE.editionName} ·{' '}
                <span data-testid="settings-app-version" className="font-mono">
                  v{RELEASE_PROFILE.version}
                </span>
                {storageState.runtimePlatform && (
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 400 }}>
                    {' '}
                    · {targetInfo.label}
                  </span>
                )}
              </div>
            </div>
            {onCheckForUpdates && (
              <Button
                variant="secondary"
                size="sm"
                data-testid="check-updates-btn"
                disabled={checkingUpdates || !isServiceConnected}
                onClick={() => {
                  void onCheckForUpdates();
                }}
              >
                <RefreshCw size={14} />
                <span>{checkingUpdates ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}</span>
              </Button>
            )}
          </div>

          {onToggleAutoCheckUpdates && (
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                fontSize: 'var(--text-xs)',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={autoCheckUpdates}
                onChange={(e) => onToggleAutoCheckUpdates(e.target.checked)}
              />
              <span>Tự động kiểm tra bản phát hành mới tối đa 1 lần mỗi ngày khi có mạng</span>
            </label>
          )}

          {updateCheckResult && updateCheckResult.status === 'update_available' && (
            <div
              data-testid="update-available-banner"
              style={{
                padding: '0.8rem 0.95rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--info-border)',
                backgroundColor: 'var(--info-bg)',
                color: 'var(--info-fg)',
                display: 'grid',
                gap: '0.5rem',
                fontSize: 'var(--text-sm)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                <strong>
                  Có phiên bản mới: v{updateCheckResult.latestVersion} (đang dùng v
                  {updateCheckResult.currentVersion})
                </strong>
                {updateCheckResult.releaseName && (
                  <span className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                    {updateCheckResult.releaseName}
                  </span>
                )}
              </div>

              {updateCheckResult.releaseNotes && (
                <pre
                  style={{
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'var(--font-sans)',
                    fontSize: 'var(--text-xs)',
                    lineHeight: 1.55,
                  }}
                >
                  {updateCheckResult.releaseNotes}
                </pre>
              )}

              <div style={{ fontSize: 'var(--text-xs)' }}>
                <strong>Lưu ý cập nhật an toàn:</strong> Hãy đóng cửa sổ DB Studio hiện tại trước
                khi mở phiên bản mới. Giải nén bản mới vào thư mục khác — toàn bộ tiến độ học tập
                sẽ tự động giữ nguyên.
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {(updateCheckResult.assetDownloadUrl || updateCheckResult.releaseUrl) && (
                  <a
                    href={updateCheckResult.assetDownloadUrl || updateCheckResult.releaseUrl || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn--primary btn--sm"
                    style={{ textDecoration: 'none' }}
                  >
                    <ExternalLink size={14} />
                    <span>
                      {updateCheckResult.assetName
                        ? `Tải ${updateCheckResult.assetName}`
                        : 'Mở trang tải bản mới'}
                    </span>
                  </a>
                )}
                {updateCheckResult.assetDownloadUrl && updateCheckResult.releaseUrl && (
                  <a
                    href={updateCheckResult.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn--secondary btn--sm"
                    style={{ textDecoration: 'none' }}
                  >
                    <span>Xem trang GitHub Releases</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {updateCheckResult && updateCheckResult.status !== 'update_available' && (
            <FeedbackMessage
              tone={
                updateCheckResult.status === 'up_to_date'
                  ? 'success'
                  : updateCheckResult.status === 'repo_not_configured'
                    ? 'info'
                    : 'warning'
              }
            >
              <span data-testid="update-check-message">{updateCheckResult.message}</span>
            </FeedbackMessage>
          )}
        </section>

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

        <section
          id="settings-learning-data"
          className="section-block"
          style={{ display: 'grid', gap: '0.9rem' }}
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
            <div className="section-label" style={{ marginBottom: 0, display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <HardDrive size={14} />
              <span>Dữ liệu học tập</span>
            </div>
            <StatusIndicator tone={statusUi.tone} label={statusUi.label} />
          </div>

          {storageState.syncStatus === 'schema_unsupported' && (
            <FeedbackMessage tone="error">
              {storageState.statusMessage ||
                `Database hiện có (v${storageState.schemaVersion}) mới hơn phiên bản ứng dụng (v${storageState.supportedSchemaVersion}). Đã khóa ghi để bảo vệ dữ liệu — hãy mở bản DB Studio mới hơn.`}
            </FeedbackMessage>
          )}

          {storageState.syncStatus === 'offline' && (
            <FeedbackMessage tone="warning">
              Không kết nối được Local Data Service. Các thay đổi hiện tại đang được giữ tạm trong bộ
              nhớ đệm trình duyệt ({storageState.pendingCount} thay đổi chờ lưu) và sẽ tự đồng bộ xuống
              SQLite ngay khi dịch vụ hoạt động trở lại.
            </FeedbackMessage>
          )}

          {storageState.conflicts.length > 0 && (
            <FeedbackMessage tone="warning">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <span>
                  Phát hiện {storageState.conflicts.length} xung đột do chỉnh sửa đồng thời ở trình
                  duyệt khác.
                </span>
                {onOpenConflicts && (
                  <Button variant="secondary" size="sm" onClick={onOpenConflicts}>
                    <AlertTriangle size={14} />
                    <span>Xử lý xung đột</span>
                  </Button>
                )}
              </div>
            </FeedbackMessage>
          )}

          <div
            style={{
              display: 'grid',
              gap: '0.5rem',
              padding: '0.75rem 0.9rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-default)',
              backgroundColor: 'var(--bg-canvas)',
              fontSize: 'var(--text-sm)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Vị trí lưu dữ liệu:</span>
              <code
                data-testid="settings-data-dir"
                className="inline-code"
                style={{ wordBreak: 'break-all' }}
              >
                {storageState.dataDir ?? 'Chưa kết nối dịch vụ (dùng tạm cache trình duyệt)'}
              </code>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Schema SQLite:</span>
              <span className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                v{storageState.schemaVersion} (hỗ trợ tối đa v{storageState.supportedSchemaVersion})
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Lưu thành công gần nhất:</span>
              <span data-testid="settings-last-saved" className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                {formatDateTimeVi(storageState.lastSavedAt)}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Sao lưu gần nhất:</span>
              <span data-testid="settings-last-backup" className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                {formatDateTimeVi(storageState.lastBackupAt)}
              </span>
            </div>
          </div>

          {storageState.migrationReceipts.length > 0 ? (
            <FeedbackMessage tone="info">
              Đã hoàn tất chuyển đổi dữ liệu từ IndexedDB sang SQLite (
              {storageState.migrationReceipts.length} biên nhận xác minh; lần gần nhất lúc{' '}
              {formatDateTimeVi(storageState.migrationReceipts[0]?.migratedAt ?? null)}). IndexedDB cũ
              vẫn được giữ lại làm bản dự phòng.
            </FeedbackMessage>
          ) : (
            !storageState.hasLegacyIdbData && (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                Nếu trước đây bạn từng học trên một trình duyệt khác bằng phiên bản cũ (trước khi có
                SQLite), hãy mở phiên bản mới bằng trình duyệt cũ đó ở{' '}
                <code className="inline-code">http://localhost:5173</code> một lần để hệ thống tự
                động chuyển tiến độ vào kho dùng chung trên máy, hoặc nhập bản sao lưu{' '}
                <code className="inline-code">.dbstudio</code>.
              </p>
            )
          )}

          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <Button
              variant="primary"
              size="sm"
              disabled={!isServiceConnected || busyAction !== null}
              onClick={handleExportClick}
            >
              <Download size={14} />
              <span>{busyAction === 'export' ? 'Đang xuất...' : 'Xuất bản sao lưu (.dbstudio)'}</span>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              disabled={!isServiceConnected || examLocked || busyAction !== null}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} />
              <span>
                {busyAction === 'preview' ? 'Đang kiểm tra tệp...' : 'Nhập bản sao lưu (.dbstudio)'}
              </span>
            </Button>
            <input
              ref={fileInputRef}
              data-testid="backup-import-input"
              type="file"
              accept=".dbstudio,.json"
              style={{ display: 'none' }}
              onChange={handleFileSelected}
            />
          </div>

          {storageFeedback && (
            <FeedbackMessage tone={storageFeedback.tone}>{storageFeedback.text}</FeedbackMessage>
          )}

          <div
            style={{
              padding: '0.75rem 0.9rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-default)',
              backgroundColor: 'var(--bg-subtle)',
              display: 'grid',
              gap: '0.35rem',
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <FolderOpen size={14} />
              <span>Hướng dẫn nâng cấp phiên bản an toàn</span>
            </div>
            <ul className="library-bullet-list" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', margin: 0 }}>
              <li>
                Dữ liệu học tập nằm cố định tại thư mục dữ liệu của hệ điều hành (<code className="inline-code">learning-data.sqlite</code>), tách biệt hoàn toàn với thư mục chứa phiên bản ứng dụng.
              </li>
              <li>
                Khi cập nhật: tải bản mới vào thư mục mới, đóng bản cũ, khởi chạy bản mới trên cùng địa chỉ <code className="inline-code">http://localhost:5173</code>. Tiến độ tự động xuất hiện lại và bạn có thể xóa thư mục bản cũ an toàn.
              </li>
              <li>
                Mọi trình duyệt trên cùng máy và tài khoản hệ điều hành (Chrome, Firefox, Safari, Edge) đều dùng chung kho SQLite này. Nên xuất thêm tệp <code className="inline-code">.dbstudio</code> trước khi chuyển sang máy tính khác.
              </li>
            </ul>
          </div>

          <div style={{ paddingTop: '0.35rem', borderTop: '1px solid var(--border-default)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              Đặt lại toàn bộ dữ liệu học tập sẽ tự động sao lưu một bản dự phòng trong{' '}
              <code className="inline-code">backups/</code> trước khi xóa.
            </span>
            <Button
              variant="danger"
              size="sm"
              disabled={examLocked || storageState.syncStatus === 'schema_unsupported' || busyAction !== null}
              onClick={() => {
                setConfirmDiscardReset(false);
                setConfirmOpen(true);
              }}
            >
              <RotateCcw size={14} />
              <span>Xóa toàn bộ bài nháp & đặt lại cài đặt</span>
            </Button>
          </div>
          {resetDone && (
            <FeedbackMessage tone="success">
              Đã đặt lại dữ liệu học tập về trạng thái mặc định.
            </FeedbackMessage>
          )}
        </section>
      </div>

      <Dialog
        open={Boolean(importCandidate)}
        onClose={() => {
          if (busyAction !== 'import') setImportCandidate(null);
        }}
        title="Xem trước & Nhập bản sao lưu (.dbstudio)"
        description={
          importCandidate
            ? `Tệp: ${importCandidate.fileName} · Tạo lúc ${new Date(
                importCandidate.preview.exportedAt,
              ).toLocaleString('vi-VN')} (App v${importCandidate.preview.appVersion})`
            : undefined
        }
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={busyAction === 'import'}
              onClick={() => setImportCandidate(null)}
            >
              Hủy
            </Button>
            <Button
              variant={importMode === 'replace' ? 'danger' : 'primary'}
              size="sm"
              disabled={
                !importCandidate ||
                importCandidate.preview.activeExamBlocked ||
                busyAction === 'import' ||
                (importMode === 'replace' &&
                  (!confirmReplaceChecked || (hasPendingOrConflicts && !confirmDiscardReplace)))
              }
              onClick={handleConfirmImport}
            >
              {busyAction === 'import'
                ? 'Đang nhập...'
                : importMode === 'merge'
                  ? 'Xác nhận gộp dữ liệu'
                  : 'Xác nhận thay thế toàn bộ'}
            </Button>
          </>
        }
      >
        {importCandidate && (
          <div style={{ display: 'grid', gap: '0.8rem', fontSize: 'var(--text-sm)' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '0.45rem',
                padding: '0.65rem 0.8rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-default)',
                backgroundColor: 'var(--bg-canvas)',
                fontSize: 'var(--text-xs)',
              }}
            >
              <div>Bài nháp câu hỏi: <strong>{importCandidate.preview.summary.theoryDraftsCount}</strong></div>
              <div>Lịch sử chấm bài: <strong>{importCandidate.preview.summary.attemptHistoryCount}</strong></div>
              <div>Sổ tay lỗi sai: <strong>{importCandidate.preview.summary.mistakeRecordsCount}</strong></div>
              <div>Bài học đã đọc: <strong>{importCandidate.preview.summary.lessonProgressCount}</strong></div>
              <div>Phiên thi thử: <strong>{importCandidate.preview.summary.mockExamSessionsCount}</strong></div>
              <div>Bài nháp SQL: <strong>{importCandidate.preview.summary.sqlDraftsCount}</strong></div>
            </div>

            {importCandidate.preview.warnings.map((w, idx) => (
              <FeedbackMessage key={idx} tone="warning">
                {w}
              </FeedbackMessage>
            ))}

            <div style={{ display: 'grid', gap: '0.45rem' }}>
              <div className="section-label" style={{ marginBottom: 0 }}>
                Chế độ nhập dữ liệu
              </div>
              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="backup-import-mode"
                  checked={importMode === 'merge'}
                  onChange={() => setImportMode('merge')}
                />
                <span>
                  <strong>Gộp an toàn (Mặc định)</strong> — Giữ bản mới hơn, không nhân đôi lịch sử và
                  không ghi đè dữ liệu mới bằng dữ liệu cũ.
                </span>
              </label>
              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="backup-import-mode"
                  checked={importMode === 'replace'}
                  onChange={() => setImportMode('replace')}
                />
                <span>
                  <strong>Thay thế toàn bộ</strong> — Tự động tạo bản sao lưu khẩn cấp trong{' '}
                  <code className="inline-code">backups/</code> rồi thay dữ liệu hiện tại bằng tệp này.
                </span>
              </label>

              {importMode === 'merge' && storageState.conflicts.length > 0 && (
                <FeedbackMessage tone="warning">
                  Đang có {storageState.conflicts.length} xung đột dữ liệu chưa giải quyết. Chế độ
                  Gộp an toàn sẽ giữ nguyên các xung đột này để bạn tự xử lý sau.
                </FeedbackMessage>
              )}

              {importMode === 'replace' && (
                <>
                  <label
                    style={{
                      display: 'flex',
                      gap: '0.5rem',
                      alignItems: 'center',
                      padding: '0.5rem 0.65rem',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--error-border)',
                      backgroundColor: 'var(--error-bg)',
                      color: 'var(--error-fg)',
                      fontSize: 'var(--text-xs)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={confirmReplaceChecked}
                      onChange={(e) => setConfirmReplaceChecked(e.target.checked)}
                    />
                    <span>Tôi hiểu thao tác này sẽ thay thế toàn bộ dữ liệu hiện có trên máy.</span>
                  </label>

                  {hasPendingOrConflicts && (
                    <label
                      style={{
                        display: 'flex',
                        gap: '0.5rem',
                        alignItems: 'center',
                        padding: '0.5rem 0.65rem',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--warning-border)',
                        backgroundColor: 'var(--warning-bg)',
                        color: 'var(--warning-fg)',
                        fontSize: 'var(--text-xs)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={confirmDiscardReplace}
                        onChange={(e) => setConfirmDiscardReplace(e.target.checked)}
                      />
                      <span>
                        Hiện có {storageState.pendingCount} thay đổi chưa đồng bộ và{' '}
                        {storageState.conflicts.length} xung đột. Tôi đồng ý hủy các thay đổi cục
                        bộ này sau khi thay thế thành công.
                      </span>
                    </label>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={confirmOpen}
        onClose={() => {
          if (busyAction !== 'reset') setConfirmOpen(false);
        }}
        title="Xác nhận đặt lại dữ liệu học tập"
        description="Hệ thống sẽ tự động sao lưu bản SQLite hiện tại vào thư mục backups/ trước khi xóa."
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={busyAction === 'reset'}
              onClick={() => setConfirmOpen(false)}
            >
              Hủy
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={busyAction === 'reset' || (hasPendingOrConflicts && !confirmDiscardReset)}
              onClick={handleConfirmReset}
            >
              {busyAction === 'reset' ? 'Đang đặt lại...' : 'Xác nhận xóa'}
            </Button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', margin: 0 }}>
            Ngân hàng câu hỏi và bài học gốc vẫn được giữ nguyên; chỉ dữ liệu tiến độ, Sổ tay lỗi sai,
            phiên thi thử và cài đặt cá nhân bị đặt lại.
          </p>

          {hasPendingOrConflicts && (
            <>
              <FeedbackMessage tone="warning">
                Cảnh báo: Hiện đang có {storageState.pendingCount} thay đổi chưa lưu xuống SQLite và{' '}
                {storageState.conflicts.length} xung đột dữ liệu chưa giải quyết. Chúng chỉ bị xóa
                sau khi máy chủ xác nhận đặt lại thành công.
              </FeedbackMessage>
              <label
                style={{
                  display: 'flex',
                  gap: '0.5rem',
                  alignItems: 'center',
                  padding: '0.5rem 0.65rem',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--error-border)',
                  backgroundColor: 'var(--error-bg)',
                  color: 'var(--error-fg)',
                  fontSize: 'var(--text-xs)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={confirmDiscardReset}
                  onChange={(e) => setConfirmDiscardReset(e.target.checked)}
                />
                <span>
                  Tôi hiểu và đồng ý hủy toàn bộ thay đổi chưa đồng bộ / xung đột hiện có.
                </span>
              </label>
            </>
          )}
        </div>
      </Dialog>
    </div>
  );
}
