import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Code2,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  Library,
  Lock,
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

export interface NavGroupConfig {
  id: 'roadmap' | 'practice-group' | 'mock-group' | 'reference-group' | 'mistakes' | 'settings';
  label: string;
  icon: ReactNode;
  route?: AppRoute;
  children?: NavItemConfig[];
}

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'roadmap', label: 'Lộ trình', icon: <CalendarDays size={17} /> },
  { id: 'practice', label: 'GK2 (Ch.4)', icon: <PenTool size={16} /> },
  { id: 'sql', label: 'SQL Lab', icon: <Code2 size={16} /> },
  { id: 'final-practice', label: 'CK Lý thuyết', icon: <GraduationCap size={16} /> },
  { id: 'mock-exam', label: 'Thi thử GK2', icon: <Clock size={16} /> },
  { id: 'sql-mock-exam', label: 'Thi thử CK Lab', icon: <Code2 size={16} /> },
  { id: 'final-mock-exam', label: 'Thi thử CK Lý thuyết', icon: <ClipboardCheck size={16} /> },
  { id: 'library', label: 'Kiến thức', icon: <BookOpen size={16} /> },
  { id: 'sql-library', label: 'Thư viện SQL', icon: <Library size={16} /> },
  { id: 'sql-documents', label: 'Tài liệu SQL', icon: <FileText size={16} /> },
  { id: 'cheat-sheet', label: 'SQL Cheat Sheet', icon: <FileSpreadsheet size={16} /> },
  { id: 'mistakes', label: 'Sổ tay lỗi sai', icon: <AlertTriangle size={17} /> },
  { id: 'settings', label: 'Cài đặt', icon: <Settings size={17} /> },
];

export const NAV_GROUPS: NavGroupConfig[] = [
  { id: 'roadmap', label: 'Lộ trình', icon: <CalendarDays size={17} />, route: 'roadmap' },
  {
    id: 'practice-group',
    label: 'Luyện tập',
    icon: <PenTool size={17} />,
    children: [
      { id: 'practice', label: 'GK2 (Ch.4)', icon: <PenTool size={15} /> },
      { id: 'sql', label: 'SQL Lab', icon: <Code2 size={15} /> },
      { id: 'final-practice', label: 'CK Lý thuyết', icon: <GraduationCap size={15} /> },
    ],
  },
  {
    id: 'mock-group',
    label: 'Thi thử',
    icon: <Clock size={17} />,
    children: [
      { id: 'mock-exam', label: 'GK2 (Ch.4)', icon: <Clock size={15} /> },
      { id: 'sql-mock-exam', label: 'CK Lab', icon: <Code2 size={15} /> },
      { id: 'final-mock-exam', label: 'CK Lý thuyết', icon: <ClipboardCheck size={15} /> },
    ],
  },
  {
    id: 'reference-group',
    label: 'Tra cứu',
    icon: <BookOpen size={17} />,
    children: [
      { id: 'library', label: 'Kiến thức', icon: <BookOpen size={15} /> },
      { id: 'sql-library', label: 'Thư viện SQL', icon: <Library size={15} /> },
      { id: 'sql-documents', label: 'Tài liệu SQL', icon: <FileText size={15} /> },
      { id: 'cheat-sheet', label: 'SQL Cheat Sheet', icon: <FileSpreadsheet size={15} /> },
    ],
  },
  { id: 'mistakes', label: 'Sổ tay lỗi sai', icon: <AlertTriangle size={17} />, route: 'mistakes' },
  { id: 'settings', label: 'Cài đặt', icon: <Settings size={17} />, route: 'settings' },
];

function findGroupForRoute(route: AppRoute): string | null {
  for (const g of NAV_GROUPS) {
    if (g.children?.some((c) => c.id === route)) return g.id;
  }
  return null;
}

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
  statusBadge?: { label: string; tone: 'info' | 'warning' | 'neutral' | 'success' | 'error' };
  examLocked?: boolean;
  lockedRoute?: AppRoute;
  children: ReactNode;
}

const MOBILE_BOTTOM_ROUTES: AppRoute[] = ['roadmap', 'final-practice', 'final-mock-exam', 'library', 'mistakes'];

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
  examLocked = false,
  lockedRoute = 'mock-exam',
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const activeGroup = findGroupForRoute(activeRoute);
    return activeGroup ? { [activeGroup]: true } : { 'practice-group': true };
  });

  useEffect(() => {
    const activeGroup = findGroupForRoute(activeRoute);
    if (activeGroup) {
      setExpandedGroups((prev) => (prev[activeGroup] ? prev : { ...prev, [activeGroup]: true }));
    }
  }, [activeRoute]);

  const currentNav = NAV_ITEMS.find((n) => n.id === activeRoute);

  const handleSelectNav = (route: AppRoute) => {
    if (examLocked && route !== lockedRoute) return;
    onNavigate(route);
    setMobileMenuOpen(false);
  };

  const toggleGroup = (groupId: string) => {
    if (sidebarCollapsed) {
      onToggleSidebar();
      setExpandedGroups((prev) => ({ ...prev, [groupId]: true }));
      return;
    }
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const renderExamLockedPanel = (compact = false) => (
    <div
      role="status"
      style={{
        margin: compact ? '0.5rem 0' : '0.75rem 0.25rem',
        padding: '0.85rem',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border-default)',
        background: 'var(--bg-subtle)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.6rem',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600, fontSize: '0.88rem' }}>
        <Lock size={15} />
        {!compact && <span>Đang làm bài thi thử</span>}
      </div>
      {!compact && (
        <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          Điều hướng tạm ẩn để bảo vệ đồng hồ, cờ đánh dấu và bài làm của bạn.
        </p>
      )}
      <Button
        variant="primary"
        size="sm"
        onClick={() => handleSelectNav(lockedRoute)}
        title="Quay lại bài thi"
      >
        {compact ? <Clock size={14} /> : 'Quay lại bài thi'}
      </Button>
    </div>
  );

  const renderNavGroups = (collapsed: boolean) => {
    if (examLocked) {
      return renderExamLockedPanel(collapsed);
    }

    return (
      <nav className="sidebar-nav" aria-label="Điều hướng 6 nhóm chính">
        {NAV_GROUPS.map((group) => {
          if (group.route) {
            const isActive = group.route === activeRoute;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => handleSelectNav(group.route!)}
                aria-current={isActive ? 'page' : undefined}
                title={collapsed ? group.label : undefined}
                className={`sidebar-link ${isActive ? 'sidebar-link--active' : ''}`.trim()}
              >
                {group.icon}
                {!collapsed && <span>{group.label}</span>}
              </button>
            );
          }

          const childrenItems = group.children ?? [];
          const hasActiveChild = childrenItems.some((c) => c.id === activeRoute);
          const isExpanded = !collapsed && Boolean(expandedGroups[group.id]);

          return (
            <div key={group.id} className="sidebar-group">
              <button
                type="button"
                onClick={() => toggleGroup(group.id)}
                aria-expanded={isExpanded}
                title={collapsed ? group.label : undefined}
                className={`sidebar-link sidebar-group-toggle ${hasActiveChild ? 'sidebar-group-toggle--active' : ''}`.trim()}
                style={{ justifyContent: collapsed ? 'center' : 'space-between' }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  {group.icon}
                  {!collapsed && <span>{group.label}</span>}
                </span>
                {!collapsed && (isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
              </button>

              {isExpanded && (
                <div
                  className="sidebar-subnav"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.2rem',
                    paddingLeft: '1.15rem',
                    marginTop: '0.15rem',
                    marginBottom: '0.25rem',
                  }}
                >
                  {childrenItems.map((child) => {
                    const isActive = child.id === activeRoute;
                    return (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => handleSelectNav(child.id)}
                        aria-current={isActive ? 'page' : undefined}
                        className={`sidebar-link sidebar-sublink ${isActive ? 'sidebar-link--active' : ''}`.trim()}
                        style={{ fontSize: '0.86rem', padding: '0.42rem 0.65rem' }}
                      >
                        {child.icon}
                        <span>{child.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    );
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

            {renderNavGroups(sidebarCollapsed)}
          </div>

          {!sidebarCollapsed && (
            <div className="sidebar-footer">
              <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                IT3090 / IT3290E
              </div>
              <div style={{ marginTop: 2 }}>
                {examLocked ? 'Đang thi thử · Đã khóa điều hướng' : 'GK2 · SQL Lab · CK Lý thuyết'}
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
              {renderNavGroups(false)}
            </div>
            <div className="sidebar-footer">IT3090 / IT3290E · GK2 · SQL Lab · CK Lý thuyết</div>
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
              aria-label={theme === 'ivory' ? 'Chuyển sang Ivory Dark' : 'Chuyển sang Ivory Light'}
            >
              {theme === 'ivory' ? <Moon size={14} /> : <Sun size={14} />}
              <span>{theme === 'ivory' ? 'Ivory Dark' : 'Ivory Light'}</span>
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
