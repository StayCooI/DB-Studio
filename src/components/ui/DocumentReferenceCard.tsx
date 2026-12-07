import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, FolderUp } from 'lucide-react';
import { SOURCE_CATALOG_BY_ID } from '@/data/sourceCatalog';
import { openPersonalDocumentInNewTab } from '@/lib/personalDocumentLibrary';
import { isTargetLockedInExam, type ProvenanceViewMode } from '@/lib/sourceProvenance';
import { usePersonalDocuments } from '@/features/documents/PersonalDocumentContext';
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';

export interface DocumentReferenceItem {
  materialId: string;
  title?: string;
  pages?: number[];
  badgeLabel?: string;
  badgeTone?: 'info' | 'neutral' | 'warning' | 'success' | 'error';
  note?: string | null;
}

interface DocumentReferenceCardProps extends DocumentReferenceItem {
  mode?: ProvenanceViewMode;
  compact?: boolean;
}

export function DocumentReferenceCard({
  materialId,
  title,
  pages = [],
  badgeLabel,
  badgeTone = 'neutral',
  note,
  mode = 'library',
  compact = false,
}: DocumentReferenceCardProps) {
  const { bundledByMaterialId, docsByMaterialId, openManagerDialog } = usePersonalDocuments();
  const entry = SOURCE_CATALOG_BY_ID[materialId];
  const bundledDoc = bundledByMaterialId[materialId];
  const localDoc = docsByMaterialId[materialId];
  const lock = isTargetLockedInExam(entry, mode);
  const displayTitle = (title || entry?.title || bundledDoc?.displayName || materialId).trim();
  const displayFile =
    bundledDoc?.originalFileName ?? localDoc?.fileName ?? entry?.localFileName ?? null;
  const normalizedPages = Array.from(new Set(pages.filter((p) => Number.isFinite(p) && p > 0))).sort(
    (a, b) => a - b,
  );
  const primaryPage = normalizedPages[0] ?? null;
  const hasBundledOrLocal = Boolean(bundledDoc || localDoc);
  const hasOpenableSource = Boolean(
    hasBundledOrLocal || (entry?.publicUrl && entry.publicLinkStatus !== 'no_verified_public_url'),
  );
  const trimmedNote = note?.trim() ?? '';
  const distinctNote =
    trimmedNote &&
    trimmedNote !== displayTitle &&
    !displayTitle.includes(trimmedNote) &&
    (!displayFile || trimmedNote !== displayFile)
      ? trimmedNote
      : null;

  const handleOpen = (targetPage: number | null) => {
    if (lock.locked) return;
    if (bundledDoc) {
      openPersonalDocumentInNewTab({
        materialId,
        page: targetPage,
        title: displayTitle,
      });
    } else if (localDoc) {
      openPersonalDocumentInNewTab({
        materialId,
        docId: localDoc.docId,
        page: targetPage,
        title: displayTitle,
      });
    } else if (entry?.publicUrl && entry.publicLinkStatus !== 'no_verified_public_url') {
      window.open(entry.publicUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      className={`doc-ref-row${compact ? ' doc-ref-row--compact' : ''}`}
      data-material-id={materialId}
    >
      <div className="doc-ref-row__left">
        {badgeLabel && <StatusIndicator tone={badgeTone} label={badgeLabel} dot={false} />}
        <span
          className="doc-ref-row__title"
          title={displayFile && displayFile !== displayTitle ? `${displayTitle} (${displayFile})` : displayTitle}
        >
          {displayTitle}
        </span>
        {!lock.locked && !hasOpenableSource && displayFile && (
          <span className="doc-ref-row__missing-file font-mono">({displayFile})</span>
        )}
        {distinctNote && <span className="doc-ref-row__note">{distinctNote}</span>}
      </div>

      <div className="doc-ref-row__right">
        {lock.locked ? (
          <span title={lock.reason ?? undefined}>
            <StatusIndicator tone="warning" label="Đã khóa khi thi" dot={false} />
          </span>
        ) : normalizedPages.length > 1 ? (
          <div className="doc-ref-card__pages" role="group" aria-label={`Mở trang tham chiếu của ${displayTitle}`}>
            {normalizedPages.map((p) => (
              <button
                key={p}
                type="button"
                className="doc-ref-page-chip"
                disabled={!hasOpenableSource}
                title={
                  hasBundledOrLocal
                    ? `Mở ${displayTitle} tại trang ${p} (tab mới)`
                    : 'Nhập file vào Kho tài liệu DB Studio để mở trực tiếp tại trang này'
                }
                onClick={() => handleOpen(p)}
              >
                <span>Tr. {p}</span>
                {hasBundledOrLocal && <ExternalLink size={11} aria-hidden="true" />}
              </button>
            ))}
          </div>
        ) : hasOpenableSource ? (
          <Button variant="secondary" size="sm" onClick={() => handleOpen(primaryPage)}>
            <ExternalLink size={12} aria-hidden="true" />
            <span>{primaryPage != null ? `Mở tài liệu (Trang ${primaryPage})` : 'Mở tài liệu'}</span>
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={() => openManagerDialog(materialId)}>
            <FolderUp size={12} aria-hidden="true" />
            <span>Nhập file</span>
          </Button>
        )}
      </div>
    </div>
  );
}

interface DocumentReferenceGroupProps {
  title?: string;
  items: DocumentReferenceItem[];
  mode?: ProvenanceViewMode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  compact?: boolean;
}

export function DocumentReferenceGroup({
  title = 'Tài liệu gốc & tham chiếu',
  items,
  mode = 'library',
  collapsible = true,
  defaultOpen = true,
  compact = true,
}: DocumentReferenceGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  const { bundledByMaterialId, docsByMaterialId } = usePersonalDocuments();

  const dedupedItems = useMemo(() => {
    const map = new Map<string, DocumentReferenceItem>();
    for (const item of items) {
      const key = `${item.materialId}::${item.badgeLabel ?? ''}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          ...item,
          pages: Array.from(new Set((item.pages ?? []).filter((p) => Number.isFinite(p) && p > 0))),
        });
      } else {
        const mergedPages = Array.from(
          new Set([...(existing.pages ?? []), ...(item.pages ?? [])].filter((p) => Number.isFinite(p) && p > 0)),
        );
        existing.pages = mergedPages;
        if (!existing.note && item.note) existing.note = item.note;
      }
    }
    return Array.from(map.values());
  }, [items]);

  if (dedupedItems.length === 0) return null;

  const stats = dedupedItems.reduce(
    (acc, item) => {
      const entry = SOURCE_CATALOG_BY_ID[item.materialId];
      const lock = isTargetLockedInExam(entry, mode);
      const hasBundledOrLocal = Boolean(bundledByMaterialId[item.materialId] || docsByMaterialId[item.materialId]);
      const hasPublicUrl = Boolean(entry?.publicUrl && entry.publicLinkStatus !== 'no_verified_public_url');
      if (lock.locked) acc.locked += 1;
      else if (hasBundledOrLocal) acc.offline += 1;
      else if (!hasPublicUrl) acc.missing += 1;
      return acc;
    },
    { offline: 0, locked: 0, missing: 0 },
  );

  const allOffline = stats.offline === dedupedItems.length && stats.locked === 0;

  return (
    <div className="doc-ref-group">
      <div className="doc-ref-group__header">
        {collapsible ? (
          <button
            type="button"
            className="doc-ref-group__toggle"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
          >
            {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            <span>{title}</span>
            <span className="doc-ref-group__count font-mono">({dedupedItems.length})</span>
          </button>
        ) : (
          <div className="doc-ref-group__title">
            <span>{title}</span>
            <span className="doc-ref-group__count font-mono">({dedupedItems.length})</span>
          </div>
        )}
        <div className="doc-ref-group__status">
          {allOffline ? (
            <StatusIndicator tone="success" label="Có sẵn offline" dot={false} />
          ) : stats.missing > 0 ? (
            <StatusIndicator
              tone="neutral"
              label={`${dedupedItems.length - stats.missing}/${dedupedItems.length} sẵn sàng`}
              dot={false}
            />
          ) : stats.locked > 0 ? (
            <StatusIndicator tone="warning" label="Một phần đang khóa" dot={false} />
          ) : null}
        </div>
      </div>

      {(!collapsible || open) && (
        <div className={`doc-ref-group__list${compact ? ' doc-ref-group__list--compact' : ''}`}>
          {dedupedItems.map((item) => (
            <DocumentReferenceCard
              key={`${item.materialId}-${item.badgeLabel ?? ''}-${(item.pages ?? []).join(',')}`}
              {...item}
              mode={mode}
              compact={compact}
            />
          ))}
        </div>
      )}
    </div>
  );
}
