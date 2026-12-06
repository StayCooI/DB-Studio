import { useEffect, useRef, useState } from 'react';
import { Check, Download, Moon, RefreshCw, RotateCcw, Sun, Upload } from 'lucide-react';
import type { ExamDatesConfig, ThemeMode } from '@/types/spec';
import { BUNDLED_DOCUMENTS_LIST } from '@/data/bundledDocuments';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { DEFAULT_EXAM_DATES, exportLocalBackup, getPreference, importLocalBackup } from '@/storage/db';
import { getRuntimeDiscoveryState, SqlLabApiError, SqlLabClient, tryResolveSqlRunnerBaseUrl, type RuntimeDiscoveryState } from '@/lib/sqlLabClient';
import type { MigrationSummary } from '@/storage/migration';
import {
  detectLocalProgressRuntime,
  flushProgressMirrorNow,
  getCachedLocalProgressRuntime,
  getLastProgressSyncStatus,
  subscribeProgressSyncStatus,
  type LocalProgressRuntimeInfo,
  type ProgressSyncStatus,
} from '@/storage/progressSync';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/FormControls';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { PageHeader } from '@/components/ui/PageHeader';
import { Dialog } from '@/components/ui/Overlay';
import { PersonalDocumentLibraryManager } from '@/features/documents/PersonalDocumentLibraryManager';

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
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [syncStatus, setSyncStatus] = useState<ProgressSyncStatus>(() => getLastProgressSyncStatus());
  const [runtimeInfo, setRuntimeInfo] = useState<LocalProgressRuntimeInfo | null>(() =>
    getCachedLocalProgressRuntime(),
  );
  const [syncingNow, setSyncingNow] = useState(false);
  const [migrationSummary, setMigrationSummary] = useState<MigrationSummary | null>(null);
  const [backupMessage, setBackupMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagDiscovery, setDiagDiscovery] = useState<RuntimeDiscoveryState>(() => getRuntimeDiscoveryState());
  const [diagRunner, setDiagRunner] = useState<{
    checked: boolean;
    ok: boolean;
    identityVerified: boolean;
    mysqlAvailable: boolean;
    mysqlVersion: string | null;
    sandboxReady: boolean;
    freeSlots: number | null;
    dbPort: number | null;
    runnerUrl: string | null;
    category: 'ok' | 'missing_dependency' | 'mysql_not_ready' | 'runner_not_ready' | 'runtime_config_error' | 'identity_mismatch';
    detail: string;
  }>({
    checked: false,
    ok: false,
    identityVerified: false,
    mysqlAvailable: false,
    mysqlVersion: null,
    sandboxReady: false,
    freeSlots: null,
    dbPort: null,
    runnerUrl: tryResolveSqlRunnerBaseUrl(),
    category: 'runner_not_ready',
    detail: 'Chưa kiểm tra',
  });
  const diagClientRef = useRef<SqlLabClient | null>(null);
  if (!diagClientRef.current) {
    diagClientRef.current = new SqlLabClient();
  }
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runDiagnostics = async (forceReconnect = false) => {
    setDiagLoading(true);
    try {
      const rt = await detectLocalProgressRuntime();
      setRuntimeInfo(rt);
      const client = diagClientRef.current!;
      const health = forceReconnect ? await client.reconnect() : await client.getHealth();
      const discovery = getRuntimeDiscoveryState();
      setDiagDiscovery(discovery);
      const readyOk = health.mysqlAvailable && health.sandboxReady !== false;
      setDiagRunner({
        checked: true,
        ok: true,
        identityVerified: Boolean(discovery.instanceToken ? health.instanceToken === discovery.instanceToken : true),
        mysqlAvailable: health.mysqlAvailable,
        mysqlVersion: health.mysqlVersion,
        sandboxReady: health.sandboxReady !== false,
        freeSlots: typeof health.freeSlots === 'number' ? health.freeSlots : null,
        dbPort: typeof health.dbPort === 'number' ? health.dbPort : discovery.dbPort,
        runnerUrl: tryResolveSqlRunnerBaseUrl(),
        category: readyOk ? 'ok' : 'mysql_not_ready',
        detail: readyOk
          ? `Node ${discovery.runtime?.nodeVersion ?? '24'} (${discovery.runtime?.nodeSource ?? 'system'}) · Runner & MySQL ${health.mysqlVersion ?? '8.4'} (${discovery.runtime?.mysqlSource ?? 'system'}) sẵn sàng offline.`
          : 'SQL Runner đang chạy nhưng MySQL 8.4 riêng hoặc sandbox chưa sẵn sàng (kiểm tra trạng thái MySQL / khởi tạo sandbox).',
      });
    } catch (err) {
      const discovery = getRuntimeDiscoveryState();
      setDiagDiscovery(discovery);
      const errCode = err instanceof SqlLabApiError ? err.code : '';
      const category =
        errCode === 'RUNNER_IDENTITY_MISMATCH'
          ? 'identity_mismatch'
          : errCode === 'RUNTIME_CONFIG_UNAVAILABLE' || errCode === 'RUNTIME_CONFIG_INVALID'
            ? 'runtime_config_error'
            : 'runner_not_ready';
      setDiagRunner({
        checked: true,
        ok: false,
        identityVerified: category !== 'identity_mismatch',
        mysqlAvailable: false,
        mysqlVersion: null,
        sandboxReady: false,
        freeSlots: null,
        dbPort: discovery.dbPort,
        runnerUrl: tryResolveSqlRunnerBaseUrl(),
        category,
        detail: err instanceof Error ? err.message : 'SQL Runner chưa sẵn sàng.',
      });
    } finally {
      setDiagLoading(false);
    }
  };

  useEffect(() => {
    const unsubscribe = subscribeProgressSyncStatus(setSyncStatus);
    if (!getCachedLocalProgressRuntime()) {
      void detectLocalProgressRuntime().then((info) => setRuntimeInfo(info));
    }
    void getPreference<MigrationSummary | null>('lastContentMigration', null).then((summary) => {
      if (summary) setMigrationSummary(summary);
    });
    void runDiagnostics(false);
    return unsubscribe;
  }, []);

  const handleSyncNow = async () => {
    setSyncingNow(true);
    try {
      const ok = await flushProgressMirrorNow({ force: true });
      setBackupMessage(
        ok
          ? { tone: 'success', text: 'Đã đồng bộ tiến trình hiện tại ra thư mục người dùng trên ổ đĩa.' }
          : { tone: 'error', text: 'Chưa kết nối được dịch vụ đồng bộ đĩa cục bộ của launcher.' },
      );
    } finally {
      setSyncingNow(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const json = await exportLocalBackup();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `db-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupMessage({ tone: 'success', text: 'Đã xuất tệp sao lưu JSON thành công.' });
    } catch (err) {
      setBackupMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể xuất sao lưu JSON.',
      });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = await importLocalBackup(text, { mode: importMode });
      setMigrationSummary(result.migrationSummary);
      void flushProgressMirrorNow({ force: true });
      const migratedTotal =
        result.migrationSummary.theoryDraftsMigrated + result.migrationSummary.mistakeRecordsMigrated;
      const modeLabel = importMode === 'merge' ? 'gộp' : 'thay thế';
      const migrateNote = migratedTotal > 0 ? ` (đã chuyển đổi ${migratedTotal} mục từ định dạng cũ)` : '';
      setBackupMessage({
        tone: 'success',
        text: `Đã ${modeLabel} ${result.recordsImported} bản ghi từ ${result.tablesImported} bảng${migrateNote}. Tải lại trang để áp dụng đầy đủ.`,
      });
    } catch (err) {
      setBackupMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể nhập tệp sao lưu JSON.',
      });
    }
  };

  const handleConfirmReset = async () => {
    await onResetAllData();
    setConfirmOpen(false);
    setResetDone(true);
  };

  return (
    <div className="page-container">
      <PageHeader
        title="Cài đặt"
        subtitle="Quản lý giao diện hiển thị, mốc ngày thi, kho tài liệu cá nhân và bộ nhớ cục bộ IndexedDB."
      />

      <div style={{ display: 'grid', gap: '1.25rem', maxWidth: 860 }}>
        <section className="section-block">
          <div className="section-label">Giao diện (Design System)</div>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <Button
              variant={theme === 'ivory' ? 'primary' : 'secondary'}
              onClick={() => onSetTheme('ivory')}
            >
              <Sun size={15} />
              <span>Ivory Light (Sáng)</span>
            </Button>
            <Button
              variant={theme === 'ivory-dark' ? 'primary' : 'secondary'}
              onClick={() => onSetTheme('ivory-dark')}
            >
              <Moon size={15} />
              <span>Ivory Dark (Tối)</span>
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

        <section className="section-block" style={{ display: 'grid', gap: '0.85rem' }}>
          <div className="section-label" style={{ marginBottom: 0 }}>
            Kho tài liệu DB Studio ({BUNDLED_DOCUMENTS_LIST.length} tài liệu gốc tích hợp sẵn &amp; tài liệu bổ sung)
          </div>
          <PersonalDocumentLibraryManager />
        </section>

        <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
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
              Chẩn đoán hệ thống thực tế
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={diagLoading}
              onClick={() => void runDiagnostics(true)}
            >
              <RefreshCw size={13} />
              <span>{diagLoading ? 'Đang kiểm tra...' : 'Kiểm tra lại'}</span>
            </Button>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '0.55rem',
            }}
          >
            <div
              style={{
                padding: '0.55rem 0.7rem',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-surface)',
                display: 'grid',
                gap: '0.25rem',
                fontSize: 'var(--text-xs)',
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>Ứng dụng &amp; Frontend Origin</span>
              <strong className="font-mono" style={{ wordBreak: 'break-all' }}>
                v{runtimeInfo?.version ?? '1.0.0'} · {runtimeInfo?.buildSha ?? diagDiscovery.buildSha ?? 'local-dev'}
              </strong>
              <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                {typeof window !== 'undefined' ? window.location.origin : 'n/a'}
                {diagDiscovery.runtime?.nodeVersion
                  ? ` · Node v${diagDiscovery.runtime.nodeVersion} (${diagDiscovery.runtime.nodeSource ?? 'system'})`
                  : ''}
              </span>
            </div>

            <div
              style={{
                padding: '0.55rem 0.7rem',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-surface)',
                display: 'grid',
                gap: '0.25rem',
                fontSize: 'var(--text-xs)',
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>SQL Runner &amp; Runtime Identity</span>
              <StatusIndicator
                tone={
                  !diagRunner.checked
                    ? 'neutral'
                    : diagRunner.ok && diagRunner.identityVerified
                      ? 'success'
                      : 'error'
                }
                label={
                  !diagRunner.checked
                    ? 'Đang kiểm tra...'
                    : diagRunner.ok && diagRunner.identityVerified
                      ? 'Đã xác minh danh tính phiên'
                      : 'Chưa kết nối / Lệch identity'
                }
                dot={false}
              />
              <span className="font-mono" style={{ color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                {diagRunner.runnerUrl ?? '(chưa có runtime URL)'}
              </span>
            </div>

            <div
              style={{
                padding: '0.55rem 0.7rem',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-surface)',
                display: 'grid',
                gap: '0.25rem',
                fontSize: 'var(--text-xs)',
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>MySQL 8.4 &amp; Sandbox Readiness</span>
              <StatusIndicator
                tone={
                  !diagRunner.checked
                    ? 'neutral'
                    : diagRunner.mysqlAvailable && diagRunner.sandboxReady
                      ? 'success'
                      : 'error'
                }
                label={
                  !diagRunner.checked
                    ? 'Đang kiểm tra...'
                    : diagRunner.mysqlAvailable && diagRunner.sandboxReady
                      ? `MySQL ${diagRunner.mysqlVersion ?? '8.4'} · Sandbox sẵn sàng`
                      : 'MySQL hoặc Sandbox chưa sẵn sàng'
                }
                dot={false}
              />
              <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                {diagRunner.dbPort ? `MySQL port: ${diagRunner.dbPort}` : 'MySQL port: n/a'}
                {diagRunner.freeSlots !== null ? ` · Slot trống: ${diagRunner.freeSlots}` : ''}
                {diagDiscovery.runtime?.mysqlSource ? ` · Nguồn: ${diagDiscovery.runtime.mysqlSource}` : ''}
              </span>
            </div>

            <div
              style={{
                padding: '0.55rem 0.7rem',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-surface)',
                display: 'grid',
                gap: '0.25rem',
                fontSize: 'var(--text-xs)',
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>Hồ sơ &amp; Đồng bộ ổ đĩa</span>
              <StatusIndicator
                tone={syncStatus.available ? 'success' : 'neutral'}
                label={syncStatus.available ? 'Đang đồng bộ ra ổ đĩa' : 'Chỉ IndexedDB trình duyệt'}
                dot={false}
              />
              <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                {runtimeInfo?.previewMode ? 'Chế độ: Xem thử cô lập' : 'Chế độ: Hồ sơ chính'}
                {runtimeInfo?.profileId ? ` · ${runtimeInfo.profileId.slice(0, 12)}` : ''}
                {syncStatus.lastRevision !== null ? ` · r${syncStatus.lastRevision}` : ''}
              </span>
            </div>
          </div>
          {diagRunner.checked && (!diagRunner.ok || !diagRunner.mysqlAvailable || !diagRunner.sandboxReady) && (
            <FeedbackMessage tone="warning">
              <strong>[{diagRunner.category}]</strong> {diagRunner.detail}
            </FeedbackMessage>
          )}
        </section>

        <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
          <div className="section-label" style={{ marginBottom: 0 }}>
            Dữ liệu cục bộ (IndexedDB)
          </div>
          <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
            Toàn bộ bài nháp, gợi ý đã mở, đánh dấu ôn lại và cấu hình ngày thi được lưu trực
            tiếp trên trình duyệt của bạn, không gửi lên máy chủ. Bạn có thể xuất/nhập JSON để
            chuyển tiến độ giữa các cổng (ví dụ từ 4173 sang 4273).
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.2rem',
                padding: '0.55rem 0.75rem',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-surface)',
                fontSize: 'var(--text-xs)',
                color: 'var(--text-secondary)',
              }}
            >
              <div style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                DB Studio v{runtimeInfo?.version ?? '1.0.0'} · Ngân hàng CK: {FINAL_THEORY_VERIFIED_QUESTIONS.length} câu trắc nghiệm · Dexie v{runtimeInfo?.storageSchemaVersion ?? 8} · Backup v2
              </div>
              {runtimeInfo?.available && (
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}>
                  Build: {runtimeInfo.buildSha ?? 'local'} · Candidate: {runtimeInfo.candidateId ?? 'local-dev'} · Nền tảng: {runtimeInfo.target ?? 'web'} · Cổng: {runtimeInfo.webPort ?? 'auto'}
                  {syncStatus.lastRevision !== null ? ` · Revision: r${syncStatus.lastRevision}` : ''}
                  {runtimeInfo.personalDocsSync ? ' · Tài liệu cá nhân: Lưu ổ đĩa' : ''}
                  {runtimeInfo.previewMode ? ' · Chế độ xem thử cô lập' : ''}
                </div>
              )}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                flexWrap: 'wrap',
                padding: '0.55rem 0.75rem',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-subtle)',
                fontSize: 'var(--text-xs)',
                color: 'var(--text-secondary)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                <Check size={13} style={{ color: syncStatus.available ? 'var(--accent-primary)' : 'var(--text-muted)' }} />
                <span>
                  {syncStatus.available
                    ? (syncStatus.message ?? 'Tự động lưu song song ra thư mục người dùng trên ổ đĩa (độc lập cổng).')
                    : 'Đồng bộ đĩa tự động kích hoạt khi mở DB Studio từ bộ phát hành chính thức.'}
                </span>
              </span>
              {syncStatus.available && (
                <Button variant="secondary" size="sm" onClick={handleSyncNow} disabled={syncingNow}>
                  <RefreshCw size={13} />
                  <span>{syncingNow ? 'Đang đồng bộ...' : 'Đồng bộ ổ đĩa ngay'}</span>
                </Button>
              )}
            </div>
            {migrationSummary &&
              (migrationSummary.theoryDraftsMigrated > 0 ||
                migrationSummary.mistakeRecordsMigrated > 0 ||
                migrationSummary.activeFinalTheoryIdRedirected) && (
                <div
                  style={{
                    fontSize: 'var(--text-xs)',
                    color: 'var(--text-secondary)',
                    padding: '0.45rem 0.75rem',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  Chuyển đổi nâng cấp ngân hàng 273 câu: {migrationSummary.theoryDraftsMigrated} bài nháp
                  {migrationSummary.theoryDraftsClearedStaleAnswer > 0
                    ? ` (${migrationSummary.theoryDraftsClearedStaleAnswer} đáp án dạng tự luận cũ đã lưu vào nháp)`
                    : ''}
                  , {migrationSummary.mistakeRecordsMigrated} lỗi sai.
                </div>
              )}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                <span>Chế độ nhập:</span>
                <select
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value === 'replace' ? 'replace' : 'merge')}
                  aria-label="Chế độ nhập sao lưu JSON"
                  style={{
                    padding: '0.28rem 0.5rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    fontSize: 'var(--text-xs)',
                  }}
                >
                  <option value="merge">Gộp tiến trình (khuyên dùng)</option>
                  <option value="replace">Thay thế toàn bộ</option>
                </select>
              </label>
            </div>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <Button variant="secondary" size="sm" onClick={handleExportBackup}>
                <Download size={14} />
                <span>Xuất sao lưu JSON</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                <span>Nhập sao lưu JSON</span>
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={handleImportFile}
              />
              <Button variant="danger" size="sm" onClick={() => setConfirmOpen(true)}>
                <RotateCcw size={14} />
                <span>Xóa toàn bộ bài nháp & đặt lại cài đặt</span>
              </Button>
            </div>
            <details
              style={{
                marginTop: '0.25rem',
                padding: '0.55rem 0.75rem',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-subtle)',
                backgroundColor: 'var(--bg-surface)',
                fontSize: 'var(--text-xs)',
                color: 'var(--text-secondary)',
              }}
            >
              <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--text-primary)' }}>
                Trợ lý nâng cấp từ bản cũ chưa có đồng bộ đĩa (ví dụ cổng 4173)
              </summary>
              <ol style={{ margin: '0.45rem 0 0 1.1rem', padding: 0, display: 'grid', gap: '0.25rem' }}>
                <li>Trình duyệt cô lập IndexedDB theo từng cổng/origin nên bản mới không tự đọc được IndexedDB của cổng cũ chưa từng đồng bộ ra ổ đĩa.</li>
                <li>Mở bản cũ tại cổng cũ (ví dụ <code className="inline-code">http://127.0.0.1:4173/#/settings</code>) và bấm <strong>Xuất sao lưu JSON</strong> (bản cũ chạy tốt một lần; sau đó đóng bằng Ctrl+C).</li>
                <li>Quay lại đây, chọn chế độ <strong>Gộp tiến trình (khuyên dùng)</strong> và bấm <strong>Nhập sao lưu JSON</strong> để chuyển toàn bộ dữ liệu + lịch sử cũ sang bản mới.</li>
              </ol>
            </details>
          </div>
          {backupMessage && (
            <FeedbackMessage tone={backupMessage.tone}>{backupMessage.text}</FeedbackMessage>
          )}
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
          phiên thi thử, tài liệu cá nhân và cài đặt trong IndexedDB bị xóa.
        </p>
      </Dialog>
    </div>
  );
}
