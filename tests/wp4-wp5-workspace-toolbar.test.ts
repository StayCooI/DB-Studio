import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('WP4 & WP5: Unified Workspace Action Toolbar & Scroll Chaining', () => {
  it('uses AnswerPaneFrame and WorkspaceActionToolbar across all 6 workspaces without legacy bottom footers', () => {
    const files = [
      'src/features/practice/TheoryWorkspace.tsx',
      'src/features/final-theory/FinalTheoryWorkspace.tsx',
      'src/features/final-theory/FinalMockExamScreen.tsx',
      'src/features/sql/SqlWorkspace.tsx',
      'src/features/sql-mock-exam/SqlMockExamRunner.tsx',
    ];

    for (const file of files) {
      const content = readWorkspaceFile(file);
      expect(content, file).toContain('AnswerPaneFrame');
      expect(content, file).toContain('WorkspaceActionToolbar');
      expect(content, file).not.toContain('workspace-sticky-actions');
    }

    const sqlMock = readWorkspaceFile('src/features/sql-mock-exam/SqlMockExamScreen.tsx');
    expect(sqlMock).toContain('sql-mock-exam--active');
    expect(sqlMock).not.toContain('sql-mock-exam__work-footer');
    expect(sqlMock).not.toContain('sql-mock-exam__submit-bar');
  });

  it('removes overscroll-behavior-y vertical scroll-chaining traps from workspace panes and review containers', () => {
    const componentsCss = readWorkspaceFile('src/styles/components.css');
    const layoutCss = readWorkspaceFile('src/styles/layout.css');
    const sqlMockCss = readWorkspaceFile('src/features/sql-mock-exam/sqlMockExam.css');

    expect(componentsCss).toContain('.ui-split-pane:has(> .answer-pane-frame)');
    expect(componentsCss).toContain('.answer-pane-frame__header');
    expect(componentsCss).toContain('.answer-pane-frame__scroll');
    expect(componentsCss).not.toMatch(/\.ui-split-pane\s*\{[^}]*overscroll-behavior-y:\s*contain/);
    expect(componentsCss).not.toMatch(/\.q-rail-scroll\s*\{[^}]*overscroll-behavior-y:\s*contain/);
    expect(componentsCss).not.toMatch(/\.exam-review-workspace__nav-scroll\s*\{[^}]*overscroll-behavior:\s*contain/);
    expect(componentsCss).not.toMatch(/\.exam-review-workspace__detail\s*\{[^}]*overscroll-behavior:\s*contain/);

    expect(layoutCss).not.toMatch(/\.workspace-scroll-page\s*\{[^}]*overscroll-behavior-y:\s*contain/);
    expect(layoutCss).not.toMatch(/\.practice-filter-bar\s*\{[^}]*overscroll-behavior-y:\s*contain/);
    expect(layoutCss).toContain('.exam-active-shell');

    expect(sqlMockCss).not.toMatch(/\.sql-mock-exam\s*\{[^}]*overscroll-behavior-y:\s*contain/);
    expect(sqlMockCss).not.toMatch(/\.sql-mock-exam__question-list\s*\{[^}]*overscroll-behavior-y:\s*contain/);
    expect(sqlMockCss).toContain('.sql-mock-exam--active');
  });
});
