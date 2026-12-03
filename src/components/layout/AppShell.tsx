import { useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  FileSpreadsheet,
  Maximize2,
  Menu,
  Minimize2,
  Moon,
  PenTool,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import type { AppRoute, ThemeMode } from '@/types/spec';
import type { SyncStatus } from '@shared/localDataContract';
import { RELEASE_PROFILE } from '@/config/releaseProfile';
import { Button } from '@/components/ui/Button';
import { StatusIndicator, type Tone } from '@/components/ui/FeedbackAndNav';

export interface NavItemConfig {
  id: AppRoute;
  label: string;
  icon: ReactNode;
}

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'roadmap', label: 'Lộ trình', icon: <CalendarDays size={17} /> },
  { id: 'practice', label: 'Luyện tập', icon: <PenTool size={17} /> },
  ...(RELEASE_PROFILE.sqlLabEnabled
    ? [{ id: 'sql' as const, label: 'SQL Lab', icon: <Code2 size={17} /> }]
    : []),
  { id: 'library', label: 'Kiến thức', icon: <BookOpen size={17} /> },
  { id: 'mock-exam', label: 'Thi thử', icon: <Clock size={17} /> },
  { id: 'mistakes', label: 'Sổ tay lỗi sai', icon: <AlertTriangle size={17} /> },
  { id: 'cheat-sheet', label: 'Cheat Sheet', icon: <FileSpreadsheet size={17} /> },
  { id: 'settings', label: 'Cài đặt', icon: <Settings size={17} /> },
];

const ALL_ROUTE_META: NavItemConfig[] = [
  ...NAV_ITEMS,
  ...(!RELEASE_PROFILE.sqlLabEnabled
    ? [{ id: 'sql' as const, label: 'SQL Lab', icon: <Code2 size={17} /> }]
    : []),
];

interface AppShellProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  focusMode: boolean;
  onToggleFocusMode?: () => void;
  supportsFocusMode?: boolean;
  isWorkspaceRoute?: boolean;
  headerMeta?: ReactNode;
  statusBadge?: { label: string; tone: 'info' | 'warning' | 'neutral' | 'success' };
  storageSync?: {
    status: SyncStatus;
    pendingCount: number;
    conflictCount: number;
    onOpenConflictDialog?: () => void;
    onOpenStorageSettings?: () => void;
  };
  examLocked?: boolean;
  updateAvailableVersion?: string | null;
  children: ReactNode;
}

const MOBILE_BOTTOM_ROUTES: AppRoute[] = ['roadmap', 'practice', 'library', 'mock-exam', 'mistakes'];

function getStorageIndicatorMeta(
  status: SyncStatus,
  pendingCount: number,
  conflictCount: number,
): { label: string; tone: Tone } {
  switch (status) {
    case 'saved':
      return { label: 'Đã lưu trên máy', tone: 'success' };
    case 'saving':
      return { label: 'Đang lưu', tone: 'info' };
    case 'pending':
      return {
        label: pendingCount > 1 ? `Đang chờ lưu (${pendingCount})` : 'Đang chờ lưu',
        tone: 'warning',
      };
    case 'offline':
      return {
        label:
          pendingCount > 0
            ? `Không thể kết nối dịch vụ lưu trữ · Chờ lưu (${pendingCount})`
            : 'Không thể kết nối dịch vụ lưu trữ',
        tone: 'error',
      };
    case 'conflict':
      return {
        label:
          conflictCount > 0
            ? `Có xung đột cần xử lý (${conflictCount})`
            : 'Có xung đột cần xử lý',
        tone: 'warning',
      };
    case 'schema_unsupported':
      return { label: 'Cần mở bản DB Studio mới hơn', tone: 'error' };
    case 'connecting':
    default:
      return { label: 'Đang kiểm tra kho dữ liệu...', tone: 'neutral' };
  }
}

export function AppShell({
  activeRoute,
  onNavigate,
  theme,
  onToggleTheme,
  sidebarCollapsed,
  onToggleSidebar,
  focusMode,
  onToggleFocusMode,
  supportsFocusMode = false,
  isWorkspaceRoute = false,
  headerMeta,
  statusBadge,
  storageSync,
  examLocked = false,
  updateAvailableVersion = null,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const currentNav = ALL_ROUTE_META.find((n) => n.id === activeRoute);

  const handleSelectNav = (route: AppRoute) => {
    if (examLocked && route !== 'mock-exam') return;
    onNavigate(route);
    setMobileMenuOpen(false);
  };

  return (
    <div className={`app-shell ${isWorkspaceRoute ? 'app-shell--workspace' : ''}`.trim()}>
      {!focusMode && (
        <aside
          className={`app-sidebar ${sidebarCollapsed ? 'app-sidebar--collapsed' : ''}`.trim()}
          aria-label="Thanh điều hướng chính"
        >
          <div>
            <div className="sidebar-brand">
              <div className="sidebar-brand-title">
                <span className="sidebar-brand-mark" aria-hidden="true">
                  DB
                </span>
                {!sidebarCollapsed && <span>DB Studio</span>}
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={onToggleSidebar}
                aria-label={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
                title={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
              >
                {sidebarCollapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
              </Button>
            </div>

            <nav className="sidebar-nav">
              {NAV_ITEMS.map((item) => {
                const isActive = item.id === activeRoute;
                const isDisabled = examLocked && item.id !== 'mock-exam';
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => handleSelectNav(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={isDisabled ? `${item.label} (đã khóa trong khi thi thử)` : item.label}
                    title={
                      isDisabled
                        ? `${item.label} — đã khóa trong khi làm bài thi thử`
                        : sidebarCollapsed
                          ? item.label
                          : undefined
                    }
                    className={`sidebar-link ${isActive ? 'sidebar-link--active' : ''}`.trim()}
                    style={isDisabled ? { opacity: 0.42, cursor: 'not-allowed' } : undefined}
                  >
                    {item.icon}
                    {!sidebarCollapsed && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                        <span>{item.label}</span>
                        {item.id === 'settings' && updateAvailableVersion && (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              padding: '0.05rem 0.35rem',
                              borderRadius: '999px',
                              backgroundColor: 'var(--info-bg)',
                              color: 'var(--info-fg)',
                              border: '1px solid var(--info-border)',
                            }}
                          >
                            Mới
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {!sidebarCollapsed && (
            <div className="sidebar-footer">
              <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                IT3090 / IT3290E
              </div>
              <div style={{ marginTop: 2 }}>
                {examLocked
                  ? 'Đang thi thử · Đã khóa điều hướng'
                  : `${RELEASE_PROFILE.shortEditionName} · v${RELEASE_PROFILE.version}`}
              </div>
            </div>
          )}
        </aside>
      )}

      {mobileMenuOpen && !focusMode && (
        <div
          className="mobile-drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <aside className="mobile-drawer-nav" aria-label="Điều hướng di động">
            <div>
              <div className="sidebar-brand">
                <div className="sidebar-brand-title">
                  <span className="sidebar-brand-mark" aria-hidden="true">
                    DB
                  </span>
                  <span>DB Studio</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Đóng menu"
                >
                  <X size={16} />
                </Button>
              </div>
              <nav className="sidebar-nav">
                {NAV_ITEMS.map((item) => {
                  const isActive = item.id === activeRoute;
                  const isDisabled = examLocked && item.id !== 'mock-exam';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => handleSelectNav(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`sidebar-link ${isActive ? 'sidebar-link--active' : ''}`.trim()}
                      style={isDisabled ? { opacity: 0.42, cursor: 'not-allowed' } : undefined}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="sidebar-footer">
              IT3090 / IT3290E · {RELEASE_PROFILE.shortEditionName} v{RELEASE_PROFILE.version}
            </div>
          </aside>
        </div>
      )}

      <div className="app-main">
        <header className="app-topbar">
          <div className="topbar-left">
            {!focusMode && (
              <Button
                variant="ghost"
                size="sm"
                className="mobile-menu-btn"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Mở menu điều hướng"
              >
                <Menu size={17} />
              </Button>
            )}
            <span className="topbar-title">
              {currentNav?.label ?? (activeRoute === 'sql' ? 'SQL Lab (GK2)' : 'DB Studio')}
            </span>
            {headerMeta}
          </div>

          <div className="topbar-actions">
            {storageSync && (() => {
              const meta = getStorageIndicatorMeta(
                storageSync.status,
                storageSync.pendingCount,
                storageSync.conflictCount,
              );
              if (storageSync.status === 'conflict' && storageSync.onOpenConflictDialog) {
                return (
                  <button
                    type="button"
                    data-testid="storage-sync-status"
                    onClick={storageSync.onOpenConflictDialog}
                    style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}
                    title="Bấm để xem và xử lý xung đột dữ liệu"
                  >
                    <StatusIndicator tone={meta.tone} label={meta.label} dot />
                  </button>
                );
              }
              return (
                <span
                  data-testid="storage-sync-status"
                  className="topbar-storage-badge"
                  onClick={
                    !examLocked && storageSync.onOpenStorageSettings
                      ? storageSync.onOpenStorageSettings
                      : undefined
                  }
                  style={
                    !examLocked && storageSync.onOpenStorageSettings
                      ? { cursor: 'pointer' }
                      : undefined
                  }
                  title="Trạng thái lưu dữ liệu học tập cục bộ trên máy"
                >
                  <StatusIndicator tone={meta.tone} label={meta.label} dot />
                </span>
              );
            })()}
            {statusBadge && (
              <span className="topbar-demo-badge">
                <StatusIndicator tone={statusBadge.tone} label={statusBadge.label} dot={false} />
              </span>
            )}
            {supportsFocusMode && onToggleFocusMode && (
              <Button
                variant={focusMode ? 'primary' : 'secondary'}
                size="sm"
                onClick={onToggleFocusMode}
                aria-pressed={focusMode}
                aria-label={focusMode ? 'Thoát chế độ tập trung' : 'Bật chế độ tập trung'}
                title={focusMode ? 'Thoát tập trung' : 'Chế độ tập trung'}
              >
                {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                <span className="topbar-btn-label">
                  {focusMode ? 'Thoát tập trung' : 'Chế độ tập trung'}
                </span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={onToggleTheme}
              aria-label={theme === 'ivory' ? 'Chuyển sang Obsidian Lab' : 'Chuyển sang Ivory Studio'}
            >
              {theme === 'ivory' ? <Moon size={14} /> : <Sun size={14} />}
              <span>{theme === 'ivory' ? 'Obsidian' : 'Ivory'}</span>
            </Button>
          </div>
        </header>

        <main className={`app-content ${isWorkspaceRoute ? 'app-content--workspace' : ''}`.trim()}>
          {children}
        </main>

        {!focusMode && !examLocked && (
          <nav className="mobile-bottom-nav" aria-label="Điều hướng nhanh di động">
            {MOBILE_BOTTOM_ROUTES.map((rId) => {
              const item = NAV_ITEMS.find((n) => n.id === rId);
              if (!item) return null;
              const isActive = item.id === activeRoute;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectNav(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`mobile-bottom-nav-item ${isActive ? 'mobile-bottom-nav-item--active' : ''}`.trim()}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </div>
  );
}
