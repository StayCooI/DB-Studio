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
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';

export interface NavItemConfig {
  id: AppRoute;
  label: string;
  icon: ReactNode;
}

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'roadmap', label: 'Lộ trình', icon: <CalendarDays size={17} /> },
  { id: 'practice', label: 'Luyện tập', icon: <PenTool size={17} /> },
  { id: 'sql', label: 'SQL Lab', icon: <Code2 size={17} /> },
  { id: 'library', label: 'Kiến thức', icon: <BookOpen size={17} /> },
  { id: 'mock-exam', label: 'Thi thử', icon: <Clock size={17} /> },
  { id: 'mistakes', label: 'Sổ tay lỗi sai', icon: <AlertTriangle size={17} /> },
  { id: 'cheat-sheet', label: 'Cheat Sheet', icon: <FileSpreadsheet size={17} /> },
  { id: 'settings', label: 'Cài đặt', icon: <Settings size={17} /> },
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
  children: ReactNode;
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
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const currentNav = NAV_ITEMS.find((n) => n.id === activeRoute);

  const handleSelectNav = (route: AppRoute) => {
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
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectNav(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={item.label}
                    title={sidebarCollapsed ? item.label : undefined}
                    className={`sidebar-link ${isActive ? 'sidebar-link--active' : ''}`.trim()}
                  >
                    {item.icon}
                    {!sidebarCollapsed && <span>{item.label}</span>}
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
                Phase 1 · Giao diện & dữ liệu mẫu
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
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectNav(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`sidebar-link ${isActive ? 'sidebar-link--active' : ''}`.trim()}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="sidebar-footer">IT3090 / IT3290E · Phase 1 Demo</div>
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
            <span className="topbar-title">{currentNav?.label ?? 'DB Studio'}</span>
            {headerMeta}
          </div>

          <div className="topbar-actions">
            <span className="topbar-demo-badge">
              <StatusIndicator tone="warning" label="Dữ liệu minh họa Phase 1" dot={false} />
            </span>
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
      </div>
    </div>
  );
}
