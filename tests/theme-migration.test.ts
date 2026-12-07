import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeThemeMode } from '@/types/spec';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

describe('Ivory Light & Ivory Dark Theme Consistency (WP5)', () => {
  it('migrates legacy obsidian theme preference cleanly to ivory-dark and falls back invalid values to ivory', () => {
    expect(normalizeThemeMode('obsidian')).toBe('ivory-dark');
    expect(normalizeThemeMode('ivory-dark')).toBe('ivory-dark');
    expect(normalizeThemeMode('ivory')).toBe('ivory');
    expect(normalizeThemeMode(null)).toBe('ivory');
    expect(normalizeThemeMode(undefined)).toBe('ivory');
    expect(normalizeThemeMode('purple-mode')).toBe('ivory');
  });

  it('defines green Ivory Dark tokens with zero legacy purple hex codes', () => {
    const tokensCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/tokens.css'), 'utf8');
    expect(tokensCss).toContain("[data-theme='ivory']");
    expect(tokensCss).toContain("[data-theme='ivory-dark']");
    expect(tokensCss).toContain('--accent-text: #37664E;');
    expect(tokensCss).toContain('--accent: #315E4B;');
    expect(tokensCss).toContain('--accent-text: #80B69B;');

    for (const purpleHex of ['#A49AF5', '#B6AEF7', '#8B5CF6', '#4C1D95', '#EDE9FE', '#DDD6FE', '#A78BFA']) {
      expect(tokensCss.toUpperCase()).not.toContain(purpleHex);
    }
  });

  it('defines Monaco db-studio-ivory-dark palette and keeps A4 paper print styles light', () => {
    const sqlEditorTsx = fs.readFileSync(path.join(REPO_ROOT, 'src/features/sql/SqlEditor.tsx'), 'utf8');
    expect(sqlEditorTsx).toContain('db-studio-ivory-dark');
    expect(sqlEditorTsx).not.toContain('db-studio-obsidian');

    const layoutCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/layout.css'), 'utf8');
    const a4BlockMatch = /\.sql-doc-a4-sheet\s*\{[\s\S]*?\}/.exec(layoutCss);
    expect(a4BlockMatch?.[0]).toContain('color-scheme: light;');
    expect(a4BlockMatch?.[0]).toContain('background: #ffffff;');
  });
});
