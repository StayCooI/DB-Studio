import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, ExternalLink, FileText, FolderUp, Lock } from 'lucide-react';
import { openPersonalDocumentInNewTab } from '@/lib/personalDocumentLibrary';
import {
  resolveQuestionSourceProvenance,
  type ProvenanceViewMode,
  type ResolvedDocumentTarget,
} from '@/lib/sourceProvenance';
import { usePersonalDocuments } from '@/features/documents/PersonalDocumentContext';
import type { QuestionSource } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';

interface OriginalSourcePanelProps {
  source: QuestionSource;
  discrepancyNote?: string | null;
  mode: ProvenanceViewMode;
  alternateMaterialIds?: string[];
  relatedKnowledgeIds?: string[];
}

export function OriginalSourcePanel({
  source,
  discrepancyNote,
  mode,
  alternateMaterialIds,
  relatedKnowledgeIds,
}: OriginalSourcePanelProps) {
  const [open, setOpen] = useState(false);
  const { bundledByMaterialId, docsByMaterialId, openManagerDialog } = usePersonalDocuments();
  const resolved = resolveQuestionSourceProvenance(
    { source, discrepancyNote, alternateMaterialIds, relatedKnowledgeIds },
    { mode },
  );

  const primaryTarget = resolved.targets[0];
  const primaryBundledDoc =
    primaryTarget?.materialId ? bundledByMaterialId[primaryTarget.materialId] : undefined;
  const primaryLocalDoc =
    primaryTarget?.materialId ? docsByMaterialId[primaryTarget.materialId] : undefined;
  const primaryAvailable = Boolean(primaryBundledDoc || primaryLocalDoc);

  const buttonLabel = resolved.isSynthetic
    ? resolved.targets.length > 0
      ? 'Thông tin nguồn'
      : 'Nguồn tự biên soạn'
    : 'Thông tin nguồn';

  const openTarget = (target: ResolvedDocumentTarget, page?: number | null) => {
    if (target.lockedInExam || !target.materialId) return;
    const bundledDoc = bundledByMaterialId[target.materialId];
    if (bundledDoc) {
      openPersonalDocumentInNewTab({
        materialId: target.materialId,
        page: page ?? target.page,
        title: target.title,
      });
      return;
    }
    const localDoc = docsByMaterialId[target.materialId];
    if (localDoc) {
      openPersonalDocumentInNewTab({
        materialId: target.materialId,
        docId: localDoc.docId,
        page: page ?? target.page,
        title: target.title,
      });
      return;
    }
    if (target.publicUrl) {
      window.open(target.publicUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className="original-source-wrap">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
        {primaryTarget && !primaryTarget.lockedInExam && primaryAvailable && (
          <button
            type="button"
            className="original-source-toggle"
            onClick={() => openTarget(primaryTarget)}
            title={`Mở ${primaryTarget.title}${primaryTarget.page != null ? ` tại trang ${primaryTarget.page}` : ''} trong tab mới${primaryTarget.answerWarning ? ` — ${primaryTarget.answerWarning}` : ''}`}
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>
              {primaryTarget.isOriginalExam
                ? `Mở đề gốc${primaryTarget.page != null ? ` · Trang ${primaryTarget.page}` : ''}`
                : `Mở tài liệu gốc${primaryTarget.page != null ? ` (Tr. ${primaryTarget.page})` : ''}`}
            </span>
          </button>
        )}

        <button
          type="button"
          className="original-source-toggle"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <FileText size={13} aria-hidden="true" />
          <span>{buttonLabel}</span>
          {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        </button>
      </div>

      {resolved.answerWarning && (
        <div className="original-source-warning" role="note">
          <AlertTriangle size={12} aria-hidden="true" />
          <span>{resolved.answerWarning}</span>
        </div>
      )}

      {open && (
        <div className="original-source-panel" role="region" aria-label="Thông tin tài liệu gốc">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
            <StatusIndicator
              tone={resolved.isSynthetic ? 'warning' : 'info'}
              label={resolved.provenanceCategoryLabel}
              dot={false}
            />
            {resolved.targets.length > 1 && (
              <StatusIndicator
                tone="neutral"
                label={`${resolved.targets.length} tài liệu liên quan`}
                dot={false}
              />
            )}
          </div>

          <div className="original-source-row">
            <strong>Tài liệu:</strong>{' '}
            <span>{resolved.documentTitle}</span>
            {resolved.localFileName && (
              <span className="original-source-file font-mono"> ({resolved.localFileName})</span>
            )}
          </div>

          {(resolved.examLabel || resolved.questionCode || resolved.pageOrSlide) && (
            <div className="original-source-row">
              <strong>Tham chiếu:</strong>{' '}
              <span>
                {[resolved.examLabel, resolved.pageOrSlide, resolved.questionCode]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          )}

          {resolved.adaptationNote && (
            <div className="original-source-row">
              <strong>Ghi chú điều chỉnh:</strong> <span>{resolved.adaptationNote}</span>
            </div>
          )}

          {(!primaryAvailable || resolved.linkHiddenDuringExam) && (
            <div className="original-source-status">
              {resolved.linkHiddenDuringExam && <Lock size={13} aria-hidden="true" />}
              <span>{resolved.statusMessage}</span>
            </div>
          )}

          {resolved.targets.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', paddingTop: '0.25rem' }}>
              {resolved.targets.map((target, idx) => {
                const bundledDoc = target.materialId ? bundledByMaterialId[target.materialId] : undefined;
                const localDoc = target.materialId ? docsByMaterialId[target.materialId] : undefined;
                const available = Boolean(bundledDoc || localDoc);
                return (
                  <div
                    key={`${target.materialId ?? 'none'}-${idx}`}
                    style={{
                      padding: '0.45rem 0.55rem',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--border-default)',
                      backgroundColor: 'var(--bg-surface)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.3rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 'var(--text-xs)' }}>{target.title}</strong>
                      {target.lockedInExam ? (
                        <StatusIndicator tone="warning" label="Đang khóa" dot={false} />
                      ) : bundledDoc ? (
                        <StatusIndicator tone="success" label="Tích hợp sẵn" dot={false} />
                      ) : localDoc ? (
                        <StatusIndicator tone="success" label="Sẵn sàng mở" dot={false} />
                      ) : (
                        <StatusIndicator tone="neutral" label="Chưa nhập file" dot={false} />
                      )}
                    </div>

                    {target.localFileName && (
                      <div className="original-source-file font-mono">
                        {bundledDoc?.originalFileName ?? localDoc?.fileName ?? target.localFileName}
                        {target.page != null ? ` · Trang ${target.page}` : ''}
                      </div>
                    )}

                    {target.lockedInExam ? (
                      <div className="original-source-status">
                        <Lock size={12} aria-hidden="true" />
                        <span>{target.lockReason}</span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
                          {idx === 0 && primaryAvailable && !target.lockedInExam ? null : available ? (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => openTarget(target)}
                            >
                              <ExternalLink size={12} aria-hidden="true" />
                              <span>
                                {target.isOriginalExam
                                  ? `Mở đề gốc${target.page != null ? ` · Trang ${target.page}` : ''}`
                                  : target.page != null
                                    ? `Mở trang ${target.page} (tab mới)`
                                    : 'Mở tài liệu (tab mới)'}
                              </span>
                            </Button>
                          ) : target.publicUrl ? (
                            <a
                              href={target.publicUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="original-source-link"
                            >
                              <span>Mở tài liệu gốc (tab mới)</span>
                              <ExternalLink size={12} aria-hidden="true" />
                            </a>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => openManagerDialog(target.materialId ?? undefined)}
                            >
                              <FolderUp size={12} aria-hidden="true" />
                              <span>Nhập / Liên kết file gốc</span>
                            </Button>
                          )}
                        </div>
                        {idx > 0 && target.answerWarning && (
                          <div className="original-source-warning" role="note">
                            <AlertTriangle size={12} aria-hidden="true" />
                            <span>{target.answerWarning}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {resolved.targets.length === 0 && resolved.publicUrl && !resolved.linkHiddenDuringExam && (
            <div className="original-source-link-row">
              <a
                href={resolved.publicUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="original-source-link"
              >
                <span>Mở tài liệu gốc (tab mới)</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
