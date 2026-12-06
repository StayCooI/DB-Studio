const STORAGE_KEY = 'dbstudio.layoutPrefs.v1';

export const LAYOUT_KEY_REVIEW_SQL_WORD_WRAP = 'reviewSqlWordWrap';
export const LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT = 'sqlReviewCompareSplit';
export const LAYOUT_KEY_REVIEW_NAV_WIDTH = 'reviewNavigatorWidth';
export const LAYOUT_KEY_REVIEW_NAV_COLLAPSED = 'reviewNavigatorCollapsed';

const layoutListeners = new Set<() => void>();

function notifyLayoutChange(): void {
  for (const listener of layoutListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeLayoutPreferences(listener: () => void): () => void {
  layoutListeners.add(listener);
  return () => layoutListeners.delete(listener);
}

/**
 * Clamps a numeric layout measurement cleanly between `min` and `max`.
 */
export function clampLayoutValue(value: number, min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Computes a viewport-aware panel width so side panels never crush the main workspace.
 */
export function clampPanelWidthForViewport(
  width: number,
  minWidth: number,
  maxWidth: number,
  viewportWidth: number,
  minWorkspaceRemaining: number,
): number {
  const safeViewport = Number.isFinite(viewportWidth) ? viewportWidth : 1280;
  const effectiveMax = Math.max(minWidth, Math.min(maxWidth, safeViewport - minWorkspaceRemaining));
  return clampLayoutValue(Math.round(width), minWidth, effectiveMax);
}

/**
 * Computes how many tile columns fit inside a container width given minimum tile size and gap.
 */
export function computeAdaptiveColumns(
  containerWidth: number,
  minTileWidth = 40,
  gap = 6,
  maxColumns = 6,
): number {
  return Math.max(
    1,
    Math.min(maxColumns, Math.floor((Math.max(0, containerWidth) + gap) / (minTileWidth + gap))),
  );
}

function readPrefsMap(): Record<string, unknown> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writePrefsMap(nextMap: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(nextMap));
  } catch {
    // Ignore storage quota / sandbox exceptions gracefully.
  }
  notifyLayoutChange();
}

/**
 * Reads a persisted numeric layout value with strict finite + bounds checking.
 */
export function readLayoutNumber(key: string, fallback: number, min: number, max: number): number {
  const map = readPrefsMap();
  const candidate = map[key];
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return clampLayoutValue(candidate, min, max);
  }
  return clampLayoutValue(fallback, min, max);
}

/**
 * Persists a numeric layout value under the unified layout preferences key.
 */
export function writeLayoutNumber(key: string, value: number): void {
  if (!Number.isFinite(value)) return;
  const map = readPrefsMap();
  map[key] = value;
  writePrefsMap(map);
}

/**
 * Reads a persisted boolean layout preference, returning `fallback` when absent or invalid.
 */
export function readLayoutBoolean(key: string, fallback: boolean): boolean {
  const map = readPrefsMap();
  const candidate = map[key];
  if (typeof candidate === 'boolean') return candidate;
  return fallback;
}

/**
 * Persists a boolean layout preference under the unified layout preferences key.
 */
export function writeLayoutBoolean(key: string, value: boolean): void {
  const map = readPrefsMap();
  map[key] = Boolean(value);
  writePrefsMap(map);
}

/**
 * Removes a stored layout preference key so the control falls back to its default.
 */
export function resetLayoutPreference(key: string): void {
  const map = readPrefsMap();
  if (!(key in map)) return;
  delete map[key];
  writePrefsMap(map);
}

export function exportLayoutPreferencesSnapshot(): Record<string, unknown> {
  return readPrefsMap();
}

export function hydrateLayoutPreferencesSnapshot(snapshot: unknown): void {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
  const existing = readPrefsMap();
  const merged = { ...existing, ...(snapshot as Record<string, unknown>) };
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota / sandbox exceptions gracefully.
  }
}
