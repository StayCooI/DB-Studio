import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileWarning,
  FolderUp,
  Lock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  BUNDLED_DOCUMENTS_BY_ID,
  getBundledDocumentAssetUrl,
  type BundledDocumentEntry,
} from '@/data/bundledDocuments';
import { SOURCE_CATALOG_BY_ID } from '@/data/sourceCatalog';
import {
  checkDocumentAccessDuringActiveExams,
  formatFileSize,
  getPersonalDocumentByMaterialId,
  importPersonalDocumentFiles,
} from '@/lib/personalDocumentLibrary';
import { db } from '@/storage/db';
import { buildPersonalDocInlineViewUrl, fetchPersonalDocBlobFromDisk } from '@/storage/progressSync';
import type { PersonalDocumentRecord } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { CodeExample } from '@/components/ui/CodeExample';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';

function parseViewerHashParams(): {
  materialId: string | null;
  docId: string | null;
  page: number | null;
  title: string | null;
} {
  const hash = window.location.hash;
  const qIndex = hash.indexOf('?');
  const search = qIndex >= 0 ? new URLSearchParams(hash.slice(qIndex + 1)) : new URLSearchParams();
  const pageRaw = search.get('page');
  const parsedPage = pageRaw ? Number(pageRaw) : null;
  return {
    materialId: search.get('materialId'),
    docId: search.get('docId'),
    page: parsedPage && Number.isFinite(parsedPage) && parsedPage > 0 ? Math.floor(parsedPage) : null,
    title: search.get('title'),
  };
}

export function DocumentViewerScreen() {
  const [params, setParams] = useState(() => parseViewerHashParams());
  const [activePage, setActivePage] = useState<number>(() => parseViewerHashParams().page ?? 1);
  const [pageInput, setPageInput] = useState<string>(() => String(parseViewerHashParams().page ?? 1));
  const [loading, setLoading] = useState(true);
  const [doc, setDoc] = useState<PersonalDocumentRecord | null>(null);
  const [bundledDoc, setBundledDoc] = useState<BundledDocumentEntry | null>(null);
  const [accessBlockReason, setAccessBlockReason] = useState<string | null>(null);
  const [accessWarning, setAccessWarning] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [inlineViewUrl, setInlineViewUrl] = useState<string | null>(null);
  const [pdfFrameStatus, setPdfFrameStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [imageZoom, setImageZoom] = useState<number>(100);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onHashChange = () => {
      const next = parseViewerHashParams();
      setParams(next);
      const nextPg = next.page ?? 1;
      setActivePage(nextPg);
      setPageInput(String(nextPg));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const nextPg = params.page ?? 1;
    setActivePage(nextPg);
    setPageInput(String(nextPg));
  }, [params.page, params.materialId, params.docId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setAccessBlockReason(null);
    setAccessWarning(null);
    setLoadError(null);
    setDoc(null);
    setBundledDoc(null);
    setInlineViewUrl(null);
    setPdfFrameStatus('loading');
    setTextPreview(null);

    (async () => {
      // Strictly verify active exam policies & parameter bindings BEFORE loading any asset
      const access = await checkDocumentAccessDuringActiveExams({
        requestedMaterialId: params.materialId,
        docId: params.docId,
      });
      if (!active) return;
      if (!access.allowed) {
        setAccessBlockReason(access.reason);
        setLoading(false);
        return;
      }
      setAccessWarning(access.warning ?? null);

      if (params.docId) {
        let found = await db.personalDocuments.get(params.docId);
        if (found && (!found.blob || found.blob.size === 0) && found.sha256) {
          const recoveredBlob = await fetchPersonalDocBlobFromDisk(found.sha256, found.mimeType, {
            fileNameHint: found.fileName,
          });
          if (recoveredBlob) {
            found = { ...found, blob: recoveredBlob };
            await db.personalDocuments.put(found);
          }
        }
        if (!active) return;
        if (found) {
          setDoc(found);
          if (found.sha256) {
            const viewCandidate = await buildPersonalDocInlineViewUrl(found.sha256, found.fileName);
            if (active && viewCandidate) {
              try {
                const headRes = await fetch(viewCandidate, { method: 'HEAD', cache: 'no-store' });
                if (active && headRes.ok) {
                  setInlineViewUrl(viewCandidate);
                }
              } catch {
                // Fall back to Blob URL when offline or local runtime endpoint is disabled.
              }
            }
          }
          if (found.mimeType.startsWith('text/') || /\.(sql|txt|md)$/i.test(found.fileName)) {
            try {
              const text = await found.blob.text();
              if (active) setTextPreview(text);
            } catch {
              // Keep null preview on binary/read error
            }
          }
          setLoading(false);
          return;
        }
      }

      const bundled = params.materialId ? BUNDLED_DOCUMENTS_BY_ID[params.materialId] : undefined;
      if (bundled) {
        try {
          const headRes = await fetch(getBundledDocumentAssetUrl(bundled.materialId), { method: 'HEAD' });
          if (!active) return;
          if (!headRes.ok) {
            setLoadError(`Không tải được tài liệu tích hợp "${bundled.originalFileName}" (HTTP ${headRes.status}).`);
            setLoading(false);
            return;
          }
          setBundledDoc(bundled);
          if (bundled.mimeType.startsWith('text/') || /\.(sql|txt|md)$/i.test(bundled.originalFileName)) {
            const textRes = await fetch(getBundledDocumentAssetUrl(bundled.materialId));
            if (active && textRes.ok) {
              setTextPreview(await textRes.text());
            }
          }
        } catch {
          if (active) {
            setLoadError(`Không thể kết nối tới máy chủ cục bộ để nạp "${bundled.originalFileName}".`);
          }
        }
        if (active) setLoading(false);
        return;
      }

      if (params.materialId) {
        const found = await getPersonalDocumentByMaterialId(params.materialId);
        if (!active) return;
        if (found) {
          setDoc(found);
          if (found.sha256) {
            const viewCandidate = await buildPersonalDocInlineViewUrl(found.sha256, found.fileName);
            if (active && viewCandidate) {
              try {
                const headRes = await fetch(viewCandidate, { method: 'HEAD', cache: 'no-store' });
                if (active && headRes.ok) {
                  setInlineViewUrl(viewCandidate);
                }
              } catch {
                // Fall back to Blob URL cleanly.
              }
            }
          }
          if (found.mimeType.startsWith('text/') || /\.(sql|txt|md)$/i.test(found.fileName)) {
            try {
              const text = await found.blob.text();
              if (active) setTextPreview(text);
            } catch {
              // Keep null preview
            }
          }
        }
      }
      setLoading(false);
    })();

    return () => {
      active = false;
    };
  }, [params.docId, params.materialId, reloadNonce]);

  // Own Blob URL lifecycle strictly for IndexedDB personal docs (fallback when inline HTTP view is unavailable)
  useEffect(() => {
    if (!doc) {
      setBlobUrl(null);
      return;
    }
    const looksLikePdf =
      doc.mimeType === 'application/pdf' || doc.fileName.toLowerCase().endsWith('.pdf');
    const sourceBlob =
      looksLikePdf && doc.blob.type !== 'application/pdf'
        ? new Blob([doc.blob], { type: 'application/pdf' })
        : doc.blob;
    const url = URL.createObjectURL(sourceBlob);
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [doc]);

  const entry = params.materialId ? SOURCE_CATALOG_BY_ID[params.materialId] : undefined;
  const activeMeta = bundledDoc
    ? {
        fileName: bundledDoc.originalFileName,
        mimeType: bundledDoc.mimeType,
        sizeBytes: bundledDoc.sizeBytes,
        pageCount: bundledDoc.pageCount,
        isBundled: true as const,
      }
    : doc
      ? {
          fileName: doc.fileName,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
          pageCount: entry?.totalPages ?? null,
          isBundled: false as const,
        }
      : null;

  const displayTitle =
    params.title || entry?.title || bundledDoc?.displayName || doc?.fileName || 'Trình xem tài liệu gốc';

  const isPdf = Boolean(
    activeMeta &&
      (activeMeta.mimeType === 'application/pdf' || activeMeta.fileName.toLowerCase().endsWith('.pdf')),
  );
  const isImage = Boolean(
    activeMeta &&
      (activeMeta.mimeType.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif)$/i.test(activeMeta.fileName)),
  );
  const isText = Boolean(textPreview !== null);

  const assetBaseUrl = useMemo(() => {
    if (bundledDoc) return getBundledDocumentAssetUrl(bundledDoc.materialId);
    if (inlineViewUrl) return inlineViewUrl;
    if (blobUrl) return blobUrl;
    return null;
  }, [bundledDoc, inlineViewUrl, blobUrl]);

  useEffect(() => {
    if (isPdf && assetBaseUrl) {
      setPdfFrameStatus('loading');
    }
  }, [assetBaseUrl, isPdf, activePage]);

  const pdfFrameSrc = useMemo(() => {
    if (!assetBaseUrl) return null;
    if (!isPdf) return assetBaseUrl;
    return activePage > 0 ? `${assetBaseUrl}#page=${activePage}` : assetBaseUrl;
  }, [assetBaseUrl, isPdf, activePage]);

  const handleJumpToPage = (targetPage: number) => {
    const maxPages = activeMeta?.pageCount ?? 9999;
    const clamped = Math.max(1, Math.min(maxPages, Math.floor(targetPage)));
    setActivePage(clamped);
    setPageInput(String(clamped));
  };

  const handleQuickImport = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const summary = await importPersonalDocumentFiles(files, {
      targetMaterialId: params.materialId ?? undefined,
    });
    if (summary.errors.length > 0) {
      setImportFeedback(summary.errors[0]);
      return;
    }
    if (summary.needsConfirmation > 0) {
      setImportFeedback(
        'Tệp trùng tên nhưng khác SHA-256 so với catalog chuẩn. Hãy kiểm tra trong Cài đặt → Kho tài liệu DB Studio.',
      );
      return;
    }
    setImportFeedback(null);
    setReloadNonce((n) => n + 1);
  };

  return (
    <div className="doc-viewer-shell">
      <header className="doc-viewer-topbar">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <strong style={{ fontFamily: 'var(--font-serif)', fontSize: '1.05rem' }}>
              {displayTitle}
            </strong>
            {isPdf && activeMeta && (
              <StatusIndicator
                tone="info"
                label={
                  activeMeta.pageCount
                    ? `Trang: ${activePage}/${activeMeta.pageCount}`
                    : `Trang tham chiếu: ${activePage}`
                }
                dot={false}
              />
            )}
            {bundledDoc ? (
              <StatusIndicator tone="success" label="Tích hợp sẵn · SHA-256" dot={false} />
            ) : doc ? (
              <StatusIndicator
                tone={doc.matchConfidence === 'exact_hash' ? 'success' : 'neutral'}
                label={doc.matchConfidence === 'exact_hash' ? 'Khớp SHA-256' : 'Tệp cá nhân bổ sung'}
                dot={false}
              />
            ) : null}
          </div>
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            {activeMeta
              ? `${activeMeta.fileName} · ${formatFileSize(activeMeta.sizeBytes)}`
              : entry?.localFileName ?? 'Chưa liên kết file'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          {!accessBlockReason && isPdf && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
              <Button
                variant="secondary"
                size="sm"
                disabled={activePage <= 1}
                onClick={() => handleJumpToPage(activePage - 1)}
                aria-label="Trang trước"
              >
                <ChevronLeft size={14} />
              </Button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Number(pageInput);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    handleJumpToPage(parsed);
                  }
                }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
              >
                <input
                  type="number"
                  min={1}
                  max={activeMeta?.pageCount ?? undefined}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  aria-label="Số trang PDF"
                  className="ui-input font-mono"
                  style={{ width: 64, padding: '0.22rem 0.4rem', fontSize: 'var(--text-xs)', textAlign: 'center' }}
                />
                <Button type="submit" variant="secondary" size="sm">
                  Tới trang
                </Button>
              </form>
              <Button
                variant="secondary"
                size="sm"
                disabled={Boolean(activeMeta?.pageCount && activePage >= activeMeta.pageCount)}
                onClick={() => handleJumpToPage(activePage + 1)}
                aria-label="Trang sau"
              >
                <ChevronRight size={14} />
              </Button>
            </div>
          )}
          {!accessBlockReason && isImage && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setImageZoom((z) => Math.max(50, z - 25))}
                aria-label="Thu nhỏ ảnh"
              >
                <ZoomOut size={14} />
              </Button>
              <span className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>{imageZoom}%</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setImageZoom((z) => Math.min(200, z + 25))}
                aria-label="Phóng to ảnh"
              >
                <ZoomIn size={14} />
              </Button>
            </>
          )}
          {!accessBlockReason && assetBaseUrl && isPdf && (
            <a
              href={pdfFrameSrc ?? assetBaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ui-btn ui-btn--secondary ui-btn--sm"
            >
              <ExternalLink size={14} />
              <span>Mở PDF gốc</span>
            </a>
          )}
          {!accessBlockReason && assetBaseUrl && activeMeta && (
            <a
              href={assetBaseUrl}
              download={activeMeta.fileName}
              className="ui-btn ui-btn--secondary ui-btn--sm"
            >
              <Download size={14} />
              <span>Tải xuống</span>
            </a>
          )}
        </div>
      </header>

      <main className="doc-viewer-body">
        {!loading && !accessBlockReason && accessWarning && (
          <div
            style={{
              padding: '0.5rem 1.15rem',
              borderBottom: '1px solid var(--border-default)',
              backgroundColor: 'var(--bg-surface)',
              flexShrink: 0,
            }}
          >
            <FeedbackMessage tone="warning">{accessWarning}</FeedbackMessage>
          </div>
        )}
        {loading ? (
          <div className="page-container">
            <FeedbackMessage tone="info">Đang xác minh quyền truy cập và mở tài liệu...</FeedbackMessage>
          </div>
        ) : accessBlockReason ? (
          <div className="page-container" style={{ maxWidth: 640 }}>
            <div className="section-block" style={{ display: 'grid', gap: '0.85rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--warning-fg)' }}>
                <Lock size={20} />
                <h2>Tài liệu đang bị khóa trong chế độ thi thử</h2>
              </div>
              <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                {accessBlockReason}
              </p>
            </div>
          </div>
        ) : loadError ? (
          <div className="page-container" style={{ maxWidth: 680 }}>
            <div className="section-block" style={{ display: 'grid', gap: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <FileWarning size={20} style={{ color: 'var(--warning-fg)' }} />
                <h2>Không nạp được tài liệu tích hợp</h2>
              </div>
              <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>{loadError}</p>
              <div>
                <Button variant="secondary" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
                  Thử lại
                </Button>
              </div>
            </div>
          </div>
        ) : !activeMeta ? (
          <div className="page-container" style={{ maxWidth: 680 }}>
            <div className="section-block" style={{ display: 'grid', gap: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <FileWarning size={20} style={{ color: 'var(--warning-fg)' }} />
                <h2>Chưa tìm thấy tệp trong Kho tài liệu DB Studio</h2>
              </div>
              <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Tài liệu này chưa thuộc bộ {Object.keys(BUNDLED_DOCUMENTS_BY_ID).length} tài liệu gốc tích hợp sẵn hoặc bạn chưa nạp bản cá nhân.
                {entry?.localFileName && (
                  <>
                    {' '}Hãy chọn tệp <code className="inline-code">{entry.localFileName}</code> từ máy của bạn để mở ngay tại trang này.
                  </>
                )}
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.sql,.md,.docx"
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleQuickImport(e.target.files);
                  e.target.value = '';
                }}
              />
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <Button variant="primary" size="sm" onClick={() => fileInputRef.current?.click()}>
                  <FolderUp size={14} />
                  <span>Chọn file để nhập &amp; mở ngay</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    window.location.hash = '#/settings';
                  }}
                >
                  <span>Quản lý Kho tài liệu DB Studio</span>
                </Button>
              </div>
              {importFeedback && <FeedbackMessage tone="warning">{importFeedback}</FeedbackMessage>}
            </div>
          </div>
        ) : isPdf && pdfFrameSrc ? (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
            {pdfFrameStatus === 'error' && (
              <div
                style={{
                  padding: '0.65rem 1.15rem',
                  borderBottom: '1px solid var(--border-default)',
                  backgroundColor: 'var(--bg-surface)',
                  flexShrink: 0,
                }}
              >
                <FeedbackMessage tone="warning">
                  Khung xem PDF nhúng gặp trở ngại trên trình duyệt này. Bạn vẫn có thể mở thẳng PDF hoặc tải xuống bằng các nút ở thanh trên.
                </FeedbackMessage>
              </div>
            )}
            <iframe
              key={`${params.materialId ?? doc?.docId ?? 'doc'}-${inlineViewUrl ? 'http' : 'blob'}-${activePage}`}
              src={pdfFrameSrc}
              title={displayTitle}
              className="doc-viewer-frame"
              onLoad={() => setPdfFrameStatus('loaded')}
              onError={() => setPdfFrameStatus('error')}
            />
          </div>
        ) : isImage && assetBaseUrl ? (
          <div className="doc-viewer-image-wrap">
            <img
              src={assetBaseUrl}
              alt={displayTitle}
              style={{
                width: `${imageZoom}%`,
                maxWidth: 'none',
                height: 'auto',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-default)',
              }}
            />
          </div>
        ) : isText && textPreview !== null ? (
          <div className="doc-viewer-text-wrap">
            <CodeExample
              code={textPreview}
              title={activeMeta.fileName}
              language={activeMeta.fileName.toLowerCase().endsWith('.sql') ? 'sql' : 'text'}
            />
          </div>
        ) : (
          <div className="page-container" style={{ maxWidth: 640 }}>
            <div className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
              <h2>Định dạng chưa hỗ trợ xem trực tiếp trên trình duyệt</h2>
              <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Trình duyệt không hỗ trợ hiển thị trực tiếp tệp <code className="inline-code">{activeMeta.fileName}</code> ({activeMeta.mimeType}).
                Bạn có thể tải tệp xuống để mở bằng ứng dụng tương ứng trên máy.
              </p>
              {assetBaseUrl && (
                <div>
                  <a href={assetBaseUrl} download={activeMeta.fileName} className="ui-btn ui-btn--primary ui-btn--md">
                    <Download size={15} />
                    <span>Tải xuống {activeMeta.fileName}</span>
                  </a>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
