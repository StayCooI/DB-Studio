import { useMemo, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Link2,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import { BUNDLED_DOCUMENTS_TOTAL_BYTES } from '@/data/bundledDocuments';
import { SOURCE_CATALOG_BY_ID, SOURCE_CATALOG_ENTRIES } from '@/data/sourceCatalog';
import {
  deletePersonalDocument,
  formatFileSize,
  importPersonalDocumentFiles,
  linkPersonalDocument,
  openPersonalDocumentInNewTab,
} from '@/lib/personalDocumentLibrary';
import { usePersonalDocuments } from './PersonalDocumentContext';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/FormControls';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';

interface PersonalDocumentLibraryManagerProps {
  focusMaterialId?: string;
}

export function PersonalDocumentLibraryManager({
  focusMaterialId,
}: PersonalDocumentLibraryManagerProps) {
  const { bundledByMaterialId, documents, docsByMaterialId } = usePersonalDocuments();
  const [filterTab, setFilterTab] = useState<'all' | 'bundled' | 'missing' | 'personal'>('all');
  const [searchQuery, setSearchQuery] = useState(() =>
    focusMaterialId ? (SOURCE_CATALOG_BY_ID[focusMaterialId]?.localFileName ?? focusMaterialId) : '',
  );
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    text: string;
  } | null>(null);

  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const personalSupplementaryDocs = useMemo(() => documents, [documents]);

  const stats = useMemo(() => {
    const bundledCount = SOURCE_CATALOG_ENTRIES.filter((e) => Boolean(bundledByMaterialId[e.materialId])).length;
    const availableCount = SOURCE_CATALOG_ENTRIES.filter(
      (e) => Boolean(bundledByMaterialId[e.materialId] || docsByMaterialId[e.materialId]),
    ).length;
    const personalBytes = documents.reduce((acc, d) => acc + d.sizeBytes, 0);
    return {
      totalCatalog: SOURCE_CATALOG_ENTRIES.length,
      bundledCount,
      availableCount,
      missingCount: SOURCE_CATALOG_ENTRIES.length - availableCount,
      personalCount: documents.length,
      bundledBytes: BUNDLED_DOCUMENTS_TOTAL_BYTES,
      personalBytes,
    };
  }, [bundledByMaterialId, docsByMaterialId, documents]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return SOURCE_CATALOG_ENTRIES.filter((entry) => {
      const hasBundled = Boolean(bundledByMaterialId[entry.materialId]);
      const hasAvailable = Boolean(hasBundled || docsByMaterialId[entry.materialId]);
      if (filterTab === 'bundled' && !hasBundled) return false;
      if (filterTab === 'missing' && hasAvailable) return false;
      if (filterTab === 'personal') return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.localFileName.toLowerCase().includes(q) ||
        entry.materialId.toLowerCase().includes(q)
      );
    });
  }, [bundledByMaterialId, docsByMaterialId, filterTab, searchQuery]);

  const handleImportFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setImporting(true);
    setImportNotice(null);
    try {
      const result = await importPersonalDocumentFiles(fileList);
      if (result.errors.length > 0) {
        setImportNotice({
          tone: result.imported > 0 ? 'warning' : 'error',
          text: `Đã nạp ${result.imported} tệp bổ sung. Lỗi: ${result.errors[0]}`,
        });
      } else {
        setFilterTab('personal');
        setImportNotice({
          tone: 'success',
          text: `Đã nạp ${result.imported} tệp vào mục Tài liệu cá nhân bổ sung (chỉ lưu cục bộ trong IndexedDB; nguồn chuẩn tích hợp sẵn luôn được ưu tiên cho ${stats.bundledCount}/${stats.totalCatalog} tài liệu gốc).`,
        });
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <FeedbackMessage tone="info">
        Toàn bộ <strong>{stats.bundledCount}/{stats.totalCatalog} tài liệu gốc môn học</strong> được tích hợp sẵn trong DB Studio
        để mở offline ngay tại trang tham chiếu (phục vụ cục bộ qua loopback, kiểm tra toàn vẹn SHA-256).
        Bạn có thể nạp thêm tệp ghi chú/PDF cá nhân ở tab bổ sung — tài liệu cá nhân không ghi đè nguồn gốc chuẩn.
      </FeedbackMessage>

      {focusMaterialId && SOURCE_CATALOG_BY_ID[focusMaterialId] && (
        <FeedbackMessage tone="success">
          Tài liệu tham chiếu: <strong>{SOURCE_CATALOG_BY_ID[focusMaterialId].title}</strong> (
          <code className="inline-code">{SOURCE_CATALOG_BY_ID[focusMaterialId].localFileName}</code>).
        </FeedbackMessage>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <StatusIndicator tone="success" label={`Tích hợp sẵn: ${stats.bundledCount}/${stats.totalCatalog}`} dot={false} />
        <StatusIndicator tone="neutral" label={`Còn thiếu: ${stats.missingCount}`} dot={false} />
        <StatusIndicator tone="info" label={`Dung lượng nguồn gốc: ${formatFileSize(stats.bundledBytes)}`} dot={false} />
        {stats.personalCount > 0 && (
          <StatusIndicator
            tone="neutral"
            label={`Tài liệu cá nhân: ${stats.personalCount} (${formatFileSize(stats.personalBytes)})`}
            dot={false}
          />
        )}
      </div>

      <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          ref={filesInputRef}
          type="file"
          multiple
          accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.sql,.md,.docx"
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleImportFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          {...({ webkitdirectory: '' } as Record<string, string>)}
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleImportFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <Button
          variant="secondary"
          size="sm"
          disabled={importing}
          onClick={() => filesInputRef.current?.click()}
        >
          <Upload size={14} />
          <span>{importing ? 'Đang nạp...' : 'Nạp thêm tài liệu cá nhân'}</span>
        </Button>

        <Button
          variant="ghost"
          size="sm"
          disabled={importing}
          onClick={() => folderInputRef.current?.click()}
        >
          <FolderOpen size={14} />
          <span>Nạp thư mục bổ sung</span>
        </Button>
      </div>

      {importNotice && (
        <FeedbackMessage tone={importNotice.tone}>{importNotice.text}</FeedbackMessage>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
          {(
            [
              { id: 'all', label: `Tất cả (${stats.totalCatalog})` },
              { id: 'bundled', label: `Tích hợp sẵn (${stats.bundledCount})` },
              { id: 'personal', label: `Tài liệu cá nhân (${stats.personalCount})` },
              { id: 'missing', label: `Còn thiếu (${stats.missingCount})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`library-filter-pill ${filterTab === tab.id ? 'library-filter-pill--active' : ''}`.trim()}
              onClick={() => setFilterTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div style={{ minWidth: 220, flex: '1 1 220px', maxWidth: 320 }}>
          <Input
            id="personal-doc-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm tên tài liệu hoặc tên file..."
          />
        </div>
      </div>

      {filterTab === 'personal' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
          {personalSupplementaryDocs.length === 0 ? (
            <FeedbackMessage tone="info">
              Chưa có tài liệu cá nhân bổ sung nào được nạp thêm. Toàn bộ {stats.bundledCount}/{stats.totalCatalog} tài liệu gốc môn học đã sẵn sàng ở tab "Tất cả".
            </FeedbackMessage>
          ) : (
            personalSupplementaryDocs.map((doc) => {
              const linkedCatalog = doc.linkedMaterialId
                ? SOURCE_CATALOG_BY_ID[doc.linkedMaterialId]
                : undefined;
              const isShadowingBundled = Boolean(
                doc.linkedMaterialId && bundledByMaterialId[doc.linkedMaterialId],
              );
              return (
                <div key={doc.docId} className="doc-ref-card">
                  <div className="doc-ref-card__head">
                    <span className="doc-ref-card__title font-mono">{doc.fileName}</span>
                    <StatusIndicator
                      tone={isShadowingBundled ? 'neutral' : 'info'}
                      label={
                        isShadowingBundled
                          ? 'Bản cá nhân (nguồn chuẩn được ưu tiên)'
                          : linkedCatalog
                            ? `Gắn: ${linkedCatalog.title}`
                            : 'Tài liệu bổ sung'
                      }
                      dot={false}
                    />
                  </div>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    SHA-256: <code className="inline-code">{doc.sha256.slice(0, 12)}</code> ·{' '}
                    {formatFileSize(doc.sizeBytes)}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        openPersonalDocumentInNewTab({
                          docId: doc.docId,
                          materialId: doc.linkedMaterialId,
                          page: 1,
                          title: doc.fileName,
                        })
                      }
                    >
                      <ExternalLink size={13} />
                      <span>Mở xem</span>
                    </Button>
                    {!doc.linkedMaterialId && (
                      <div style={{ minWidth: 220, flex: '1 1 220px' }}>
                        <Select
                          id={`manual-link-${doc.docId}`}
                          label="Gắn tham chiếu (tùy chọn)"
                          value=""
                          options={[
                            { value: '', label: '-- Chỉ giữ làm tài liệu riêng --' },
                            ...SOURCE_CATALOG_ENTRIES.filter((e) => !bundledByMaterialId[e.materialId]).map((e) => ({
                              value: e.materialId,
                              label: `${e.title} (${e.localFileName})`,
                            })),
                          ]}
                          onChange={(e) => {
                            if (e.target.value) {
                              void linkPersonalDocument(doc.docId, e.target.value, 'manual');
                            }
                          }}
                        />
                      </div>
                    )}
                    {doc.linkedMaterialId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void linkPersonalDocument(doc.docId, null, 'unlinked')}
                      >
                        <Unlink size={13} />
                        <span>Gỡ liên kết</span>
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => void deletePersonalDocument(doc.docId)}
                    >
                      <Trash2 size={13} />
                      <span>Xóa tệp</span>
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : filteredEntries.length === 0 ? (
        <FeedbackMessage tone="info">
          {filterTab === 'missing'
            ? `Không có tài liệu nào bị thiếu — ${stats.bundledCount}/${stats.totalCatalog} tài liệu gốc đã tích hợp sẵn.`
            : 'Không tìm thấy tài liệu khớp từ khóa tìm kiếm.'}
        </FeedbackMessage>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', maxHeight: 440, overflowY: 'auto' }}>
          {filteredEntries.map((entry) => {
            const bundled = bundledByMaterialId[entry.materialId];
            const personalDoc = docsByMaterialId[entry.materialId];
            const downloadUrl = bundled ? `/bundled-docs/${encodeURIComponent(entry.materialId)}` : null;
            return (
              <div key={entry.materialId} className="doc-ref-card">
                <div className="doc-ref-card__head">
                  <span className="doc-ref-card__title">{entry.title}</span>
                  {bundled ? (
                    <StatusIndicator
                      tone="success"
                      label="Tích hợp sẵn · SHA-256"
                      dot={false}
                    />
                  ) : personalDoc ? (
                    <StatusIndicator tone="info" label="Tệp cá nhân" dot={false} />
                  ) : (
                    <StatusIndicator tone="neutral" label="Chưa nhập" dot={false} />
                  )}
                </div>
                <div className="doc-ref-card__file font-mono">
                  <FileText size={12} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} aria-hidden="true" />
                  {bundled
                    ? `${bundled.originalFileName} (${formatFileSize(bundled.sizeBytes)})`
                    : personalDoc
                      ? `${personalDoc.fileName} (${formatFileSize(personalDoc.sizeBytes)})`
                      : entry.localFileName}
                  {(bundled?.pageCount ?? entry.totalPages) ? ` · ${bundled?.pageCount ?? entry.totalPages} trang` : ''}
                </div>
                <div className="doc-ref-card__actions">
                  {bundled ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() =>
                          openPersonalDocumentInNewTab({
                            materialId: entry.materialId,
                            page: 1,
                            title: entry.title,
                          })
                        }
                      >
                        <ExternalLink size={13} />
                        <span>Mở tài liệu</span>
                      </Button>
                      {downloadUrl && (
                        <a
                          href={downloadUrl}
                          download={bundled.originalFileName}
                          className="ui-btn ui-btn--secondary ui-btn--sm"
                        >
                          <Download size={13} />
                          <span>Tải về</span>
                        </a>
                      )}
                    </>
                  ) : personalDoc ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        openPersonalDocumentInNewTab({
                          materialId: entry.materialId,
                          docId: personalDoc.docId,
                          page: 1,
                          title: entry.title,
                        })
                      }
                    >
                      <ExternalLink size={13} />
                      <span>Mở tệp cá nhân</span>
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => filesInputRef.current?.click()}
                    >
                      <Link2 size={13} />
                      <span>Nạp tệp từ máy</span>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
