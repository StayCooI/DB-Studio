import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { FileText, Image as ImageIcon, Maximize2, X } from 'lucide-react';
import { VISUAL_ASSETS_BY_ID, getVisualAssetUrl } from '@/data/visualAssets';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';
import type { VisualAssetEntry } from '@/types/spec';

type VisualRenderMode = 'reconstructed' | 'original';

function VisualLightbox({
  entry,
  mode,
  onChangeMode,
  onClose,
}: {
  entry: VisualAssetEntry;
  mode: VisualRenderMode;
  onChangeMode: (next: VisualRenderMode) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="question-visual-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Phóng to: ${entry.title}`}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="question-visual-lightbox" onClick={(e) => e.stopPropagation()}>
        <div className="question-visual-card__header">
          <div className="question-visual-card__title">
            <span>{entry.title}</span>
            <span className="question-visual-card__page">Tr. {entry.sourcePage}</span>
          </div>
          <div className="question-visual-card__controls">
            <div className="visual-toggle-group" role="group" aria-label="Chế độ hiển thị hình phóng to">
              <button
                type="button"
                className={`visual-toggle-btn ${mode === 'reconstructed' ? 'visual-toggle-btn--active' : ''}`.trim()}
                onClick={() => onChangeMode('reconstructed')}
              >
                Sơ đồ rõ nét
              </button>
              <button
                type="button"
                className={`visual-toggle-btn ${mode === 'original' ? 'visual-toggle-btn--active' : ''}`.trim()}
                onClick={() => onChangeMode('original')}
              >
                Ảnh đề gốc
              </button>
            </div>
            <a
              className="visual-action-link"
              href={getVisualAssetUrl(entry.assetId, 'pdf')}
              target="_blank"
              rel="noopener noreferrer"
            >
              <FileText size={13} aria-hidden="true" />
              <span>PDF rõ nét</span>
            </a>
            <button
              type="button"
              className="visual-action-link"
              onClick={onClose}
              aria-label="Đóng hộp thoại phóng to"
            >
              <X size={13} aria-hidden="true" />
              <span>Đóng</span>
            </button>
          </div>
        </div>

        {entry.hasOriginalAnswerMarkings && mode === 'original' && (
          <div>
            <StatusIndicator tone="warning" label="Ảnh gốc có dấu đáp án" dot={false} />
          </div>
        )}

        <div className="question-visual-stage">
          <img src={getVisualAssetUrl(entry.assetId, mode)} alt={entry.title} />
        </div>
        <p className="question-visual-caption">{entry.caption}</p>
      </div>
    </div>
  );
}

function VisualAssetCard({
  entry,
  onZoom,
  mode,
  onChangeMode,
}: {
  entry: VisualAssetEntry;
  mode: VisualRenderMode;
  onChangeMode: (next: VisualRenderMode) => void;
  onZoom: () => void;
}) {
  return (
    <div className="question-visual-card">
      <div className="question-visual-card__header">
        <div className="question-visual-card__title">
          <ImageIcon size={14} aria-hidden="true" />
          <span>{entry.title}</span>
          <span className="question-visual-card__page">Tr. {entry.sourcePage}</span>
        </div>

        <div className="question-visual-card__controls">
          <div className="visual-toggle-group" role="group" aria-label={`Chế độ hiển thị ${entry.title}`}>
            <button
              type="button"
              className={`visual-toggle-btn ${mode === 'reconstructed' ? 'visual-toggle-btn--active' : ''}`.trim()}
              onClick={() => onChangeMode('reconstructed')}
            >
              Sơ đồ rõ nét
            </button>
            <button
              type="button"
              className={`visual-toggle-btn ${mode === 'original' ? 'visual-toggle-btn--active' : ''}`.trim()}
              onClick={() => onChangeMode('original')}
            >
              Ảnh đề gốc
            </button>
          </div>
          <a
            className="visual-action-link"
            href={getVisualAssetUrl(entry.assetId, 'pdf')}
            target="_blank"
            rel="noopener noreferrer"
          >
            <FileText size={13} aria-hidden="true" />
            <span>PDF rõ nét</span>
          </a>
          <button type="button" className="visual-action-link" onClick={onZoom}>
            <Maximize2 size={13} aria-hidden="true" />
            <span>Phóng to</span>
          </button>
        </div>
      </div>

      {entry.hasOriginalAnswerMarkings && mode === 'original' && (
        <div>
          <StatusIndicator tone="warning" label="Ảnh gốc có dấu đáp án" dot={false} />
        </div>
      )}

      <div className="question-visual-stage">
        <img
          src={getVisualAssetUrl(entry.assetId, mode)}
          alt={entry.title}
          loading="lazy"
        />
      </div>

      <p className="question-visual-caption">{entry.caption}</p>
    </div>
  );
}

export function QuestionVisualPanel({
  assetIds,
  compact = false,
}: {
  assetIds?: string[];
  compact?: boolean;
}) {
  const entries = useMemo(() => {
    if (!assetIds || assetIds.length === 0) return [];
    const seen = new Set<string>();
    const out: VisualAssetEntry[] = [];
    for (const id of assetIds) {
      if (seen.has(id)) continue;
      const entry = VISUAL_ASSETS_BY_ID[id];
      if (entry) {
        seen.add(id);
        out.push(entry);
      }
    }
    return out;
  }, [assetIds]);

  const [modes, setModes] = useState<Record<string, VisualRenderMode>>({});
  const [zoomAssetId, setZoomAssetId] = useState<string | null>(null);

  if (entries.length === 0) return null;

  const zoomEntry = zoomAssetId ? VISUAL_ASSETS_BY_ID[zoomAssetId] ?? null : null;

  return (
    <div className={`question-visual-panel ${compact ? 'question-visual-panel--compact' : ''}`.trim()}>
      {entries.map((entry) => {
        const mode = modes[entry.assetId] ?? 'reconstructed';
        return (
          <VisualAssetCard
            key={entry.assetId}
            entry={entry}
            mode={mode}
            onChangeMode={(next) => setModes((prev) => ({ ...prev, [entry.assetId]: next }))}
            onZoom={() => setZoomAssetId(entry.assetId)}
          />
        );
      })}

      {zoomEntry && (
        <VisualLightbox
          entry={zoomEntry}
          mode={modes[zoomEntry.assetId] ?? 'reconstructed'}
          onChangeMode={(next) => setModes((prev) => ({ ...prev, [zoomEntry.assetId]: next }))}
          onClose={() => setZoomAssetId(null)}
        />
      )}
    </div>
  );
}

export function OptionVisualInline({ assetId }: { assetId?: string }) {
  const entry = assetId ? VISUAL_ASSETS_BY_ID[assetId] : undefined;
  const [mode, setMode] = useState<VisualRenderMode>('reconstructed');
  const [zoomOpen, setZoomOpen] = useState(false);

  if (!entry) return null;

  const handleControlClick = (e: MouseEvent, fn?: () => void) => {
    e.preventDefault();
    e.stopPropagation();
    fn?.();
  };

  return (
    <div className="option-visual-inline" onClick={(e) => e.stopPropagation()}>
      <div className="option-visual-inline__toolbar">
        <div className="visual-toggle-group" role="group" aria-label={`Chế độ hình ${entry.title}`}>
          <button
            type="button"
            className={`visual-toggle-btn ${mode === 'reconstructed' ? 'visual-toggle-btn--active' : ''}`.trim()}
            onClick={(e) => handleControlClick(e, () => setMode('reconstructed'))}
          >
            SVG
          </button>
          <button
            type="button"
            className={`visual-toggle-btn ${mode === 'original' ? 'visual-toggle-btn--active' : ''}`.trim()}
            onClick={(e) => handleControlClick(e, () => setMode('original'))}
          >
            Gốc
          </button>
        </div>
        <a
          className="visual-action-link"
          href={getVisualAssetUrl(entry.assetId, 'pdf')}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          <FileText size={12} aria-hidden="true" />
          <span>PDF</span>
        </a>
        <button
          type="button"
          className="visual-action-link"
          onClick={(e) => handleControlClick(e, () => setZoomOpen(true))}
        >
          <Maximize2 size={12} aria-hidden="true" />
          <span>Phóng to</span>
        </button>
      </div>

      <div className="option-visual-inline__stage">
        <img src={getVisualAssetUrl(entry.assetId, mode)} alt={entry.title} loading="lazy" />
      </div>

      {zoomOpen && (
        <VisualLightbox
          entry={entry}
          mode={mode}
          onChangeMode={setMode}
          onClose={() => setZoomOpen(false)}
        />
      )}
    </div>
  );
}
