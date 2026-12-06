import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Maximize2, WrapText, X } from 'lucide-react';
import {
  LAYOUT_KEY_REVIEW_SQL_WORD_WRAP,
  readLayoutBoolean,
  subscribeLayoutPreferences,
  writeLayoutBoolean,
} from '@/lib/layoutPreferences';

interface CodeExampleProps {
  code: string;
  title?: string;
  language?: string;
  dialectBadge?: string;
  compact?: boolean;
  copyable?: boolean;
  className?: string;
  wordWrap?: boolean;
  defaultWordWrap?: boolean;
  onWordWrapChange?: (wrapped: boolean) => void;
  showWordWrapToggle?: boolean;
  expandable?: boolean;
  expandTitle?: string;
}

export function useReviewSqlWordWrap(defaultValue = true): [boolean, (wrapped: boolean) => void] {
  const [wrapped, setWrapped] = useState<boolean>(() =>
    readLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, defaultValue),
  );

  useEffect(() => {
    return subscribeLayoutPreferences(() => {
      setWrapped(readLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, defaultValue));
    });
  }, [defaultValue]);

  const updateWrapped = useCallback((next: boolean) => {
    const normalized = Boolean(next);
    writeLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, normalized);
    setWrapped(normalized);
  }, []);

  return [wrapped, updateWrapped];
}

const SQL_KEYWORD_LIST =
  'SELECT DISTINCT FROM JOIN INNER LEFT RIGHT OUTER CROSS NATURAL ON WHERE GROUP BY HAVING ORDER ASC DESC LIMIT OFFSET AS AND OR NOT EXISTS IN IS NULL LIKE BETWEEN UNION ALL EXCEPT INTERSECT ANY SOME CASE WHEN THEN ELSE END ELSEIF CREATE REPLACE VIEW TABLE ALTER ADD MODIFY DROP COLUMN CONSTRAINT PRIMARY KEY FOREIGN REFERENCES CHECK OPTION INSERT INTO VALUES UPDATE SET DELETE PROCEDURE FUNCTION TRIGGER BEFORE AFTER FOR EACH ROW BEGIN DECLARE WHILE DO LOOP LEAVE ITERATE REPEAT UNTIL RETURN RETURNS DETERMINISTIC READS SQL DATA MODIFIES INOUT OUT CALL SIGNAL RESIGNAL SQLSTATE CONDITION HANDLER CONTINUE EXIT FOUND DELIMITER IF DEFAULT UNIQUE INDEX AUTO_INCREMENT CASCADE RESTRICT ENGINE CHARSET COLLATE WITH RECURSIVE OVER PARTITION RANK DENSE_RANK ROW_NUMBER NEW OLD ALGORITHM TEMPTABLE MERGE CAST CONVERT SIGNED UNSIGNED';

const SQL_TYPE_LIST =
  'INT INTEGER BIGINT SMALLINT TINYINT MEDIUMINT VARCHAR NVARCHAR CHAR NCHAR DECIMAL NUMERIC FLOAT DOUBLE REAL DATE DATETIME TIMESTAMP TIME BOOLEAN BOOL TEXT MEDIUMTEXT LONGTEXT BLOB ENUM JSON';

const SQL_FUNCTION_LIST =
  'COUNT SUM AVG MIN MAX ROUND YEAR MONTH DAY DATE_SUB DATE_ADD DATEDIFF CURDATE CURRENT_DATE NOW CONCAT CONCAT_WS SUBSTRING SUBSTRING_INDEX LENGTH CHAR_LENGTH LOWER UPPER TRIM REPLACE NULLIF COALESCE IFNULL IF RANK DENSE_RANK ROW_NUMBER';

const SQL_ALL_WORDS = Array.from(
  new Set([
    ...SQL_KEYWORD_LIST.split(' '),
    ...SQL_TYPE_LIST.split(' '),
    ...SQL_FUNCTION_LIST.split(' '),
  ]),
);

const SQL_SPLIT_REGEX = new RegExp(
  `(--[^\\n]*|#[^\\n]*|/\\*[\\s\\S]*?\\*/|'(?:''|\\\\'|[^'])*'|"(?:""|\\\\"|[^"])*"|\\b(?:${SQL_ALL_WORDS.join('|')})\\b|\\b\\d+(?:\\.\\d+)?\\b|<>|!=|<=|>=|:=|[=+*/<>])`,
  'gi',
);

const SQL_KEYWORD_SET = new Set(SQL_KEYWORD_LIST.split(' ').map((w) => w.toUpperCase()));
const SQL_TYPE_SET = new Set(SQL_TYPE_LIST.split(' ').map((w) => w.toUpperCase()));
const SQL_FUNCTION_SET = new Set(SQL_FUNCTION_LIST.split(' ').map((w) => w.toUpperCase()));

export function SqlHighlighted({ value }: { value: string }) {
  const tokens = value.split(SQL_SPLIT_REGEX);
  return (
    <code>
      {tokens.map((token, index) => {
        if (!token) return null;
        let kind = '';
        if (/^(?:--|#)/.test(token) || /^\/\*/.test(token)) {
          kind = 'comment';
        } else if (/^['"]/.test(token)) {
          kind = 'string';
        } else if (/^\d+(?:\.\d+)?$/.test(token)) {
          kind = 'number';
        } else if (/^(?:<>|!=|<=|>=|:=|[=+*/<>])$/.test(token)) {
          kind = 'operator';
        } else {
          const upper = token.toUpperCase();
          if (SQL_FUNCTION_SET.has(upper)) {
            kind = 'function';
          } else if (SQL_TYPE_SET.has(upper)) {
            kind = 'type';
          } else if (SQL_KEYWORD_SET.has(upper)) {
            kind = 'keyword';
          }
        }
        return (
          <span
            key={index}
            className={kind ? `sql-token--${kind} sql-library-token--${kind}` : undefined}
          >
            {token}
          </span>
        );
      })}
    </code>
  );
}

interface CodeExampleModalContentProps {
  title: string;
  dialectBadge?: string;
  code: string;
  isSql: boolean;
  wordWrap: boolean;
  copyState: 'idle' | 'copied' | 'failed';
  onToggleWordWrap: () => void;
  onCopy: () => void;
  onClose: () => void;
  titleId: string;
  modalRef?: React.RefObject<HTMLDivElement | null>;
}

export function CodeExampleModalContent({
  title,
  dialectBadge,
  code,
  isSql,
  wordWrap,
  copyState,
  onToggleWordWrap,
  onCopy,
  onClose,
  titleId,
  modalRef,
}: CodeExampleModalContentProps) {
  return (
    <div
      ref={modalRef}
      tabIndex={-1}
      className="ui-code-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div className="ui-code-modal__header">
        <div className="ui-code-modal__title-wrap">
          <h3 id={titleId} className="ui-code-modal__title">
            {title}
          </h3>
          {dialectBadge && <span className="ui-code-card__badge font-mono">{dialectBadge}</span>}
        </div>
        <div className="ui-code-modal__actions">
          <button
            type="button"
            className={`ui-code-card__btn ${wordWrap ? 'is-active' : ''}`.trim()}
            aria-pressed={wordWrap}
            onClick={onToggleWordWrap}
          >
            <WrapText size={13} aria-hidden="true" />
            <span>{wordWrap ? 'Tự xuống dòng: Bật' : 'Tự xuống dòng: Tắt'}</span>
          </button>
          <button
            type="button"
            className="ui-code-card__copy"
            onClick={onCopy}
            aria-label={`Sao chép ${title}`}
          >
            {copyState === 'copied' ? (
              <>
                <Check size={13} aria-hidden="true" />
                <span>Đã sao chép</span>
              </>
            ) : (
              <>
                <Copy size={13} aria-hidden="true" />
                <span>{copyState === 'failed' ? 'Lỗi sao chép' : 'Sao chép'}</span>
              </>
            )}
          </button>
          <button
            type="button"
            className="ui-code-card__btn"
            onClick={onClose}
            aria-label="Đóng khung xem SQL mở rộng"
          >
            <X size={14} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>
      </div>
      <div className="ui-code-modal__body">
        <pre
          className={`ui-code-modal__pre ${wordWrap ? 'ui-code-card__pre--wrap' : 'ui-code-card__pre--nowrap'}`.trim()}
        >
          {isSql ? <SqlHighlighted value={code} /> : <code>{code}</code>}
        </pre>
      </div>
    </div>
  );
}

export function CodeExample({
  code,
  title,
  language = 'sql',
  dialectBadge,
  compact = false,
  copyable = true,
  className = '',
  wordWrap,
  defaultWordWrap = true,
  onWordWrapChange,
  showWordWrapToggle,
  expandable,
  expandTitle,
}: CodeExampleProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [internalWordWrap, setInternalWordWrap] = useState(defaultWordWrap);
  const [expandedOpen, setExpandedOpen] = useState(false);
  const [modalWordWrap, setModalWordWrap] = useState(false);
  const isSql = !language || /^(sql|mysql)$/i.test(language);
  const canToggleWrap = showWordWrapToggle ?? isSql;
  const canExpand = expandable ?? isSql;
  const effectiveWordWrap = wordWrap !== undefined ? wordWrap : internalWordWrap;
  const expandTriggerRef = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const modalTitleId = useId();
  const resolvedExpandTitle =
    expandTitle ?? title ?? (dialectBadge ? `Xem SQL mở rộng · ${dialectBadge}` : 'Xem SQL mở rộng');

  const handleToggleWrap = () => {
    const next = !effectiveWordWrap;
    if (wordWrap === undefined) {
      setInternalWordWrap(next);
    }
    onWordWrapChange?.(next);
  };

  const handleOpenExpanded = () => {
    // Open wide viewer unwrapped by default so users can inspect original formatting cleanly.
    setModalWordWrap(false);
    setExpandedOpen(true);
  };

  useEffect(() => {
    if (!expandedOpen) return;
    const triggerNode = expandTriggerRef.current;
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalRef.current?.focus({ preventScroll: true });
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setExpandedOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      const returnTarget = triggerNode ?? prevFocused;
      returnTarget?.focus({ preventScroll: true });
    };
  }, [expandedOpen]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        setCopyState((prev) => (prev === 'idle' ? 'idle' : 'idle'));
      }, 2200);
    }
  };

  const hasHeader = Boolean(title || dialectBadge || copyable || canToggleWrap || canExpand);

  return (
    <div className={`ui-code-card ${compact ? 'ui-code-card--compact' : ''} ${className}`.trim()}>
      {hasHeader && (
        <div className="ui-code-card__header">
          <div className="ui-code-card__title">
            {title && <span>{title}</span>}
            {dialectBadge && <span className="ui-code-card__badge font-mono">{dialectBadge}</span>}
            {!title && !dialectBadge && language && (
              <span className="ui-code-card__badge font-mono">{language.toUpperCase()}</span>
            )}
          </div>
          <div className="ui-code-card__actions no-print">
            {canToggleWrap && (
              <button
                type="button"
                className={`ui-code-card__btn ${effectiveWordWrap ? 'is-active' : ''}`.trim()}
                aria-pressed={effectiveWordWrap}
                onClick={handleToggleWrap}
                title="Bật hoặc tắt tự xuống dòng khi xem câu lệnh SQL"
              >
                <WrapText size={13} aria-hidden="true" />
                <span>{effectiveWordWrap ? 'Tự xuống dòng: Bật' : 'Tự xuống dòng: Tắt'}</span>
              </button>
            )}
            {canExpand && (
              <button
                ref={expandTriggerRef}
                type="button"
                className="ui-code-card__btn"
                onClick={handleOpenExpanded}
                title="Mở khung rộng để xem nguyên bản SQL không xuống dòng"
              >
                <Maximize2 size={13} aria-hidden="true" />
                <span>Mở rộng</span>
              </button>
            )}
            {copyable && (
              <button
                type="button"
                className="ui-code-card__copy"
                onClick={() => void handleCopy()}
                aria-label={title ? `Sao chép ${title}` : 'Sao chép mã'}
              >
                {copyState === 'copied' ? (
                  <>
                    <Check size={13} aria-hidden="true" />
                    <span>Đã sao chép</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} aria-hidden="true" />
                    <span>{copyState === 'failed' ? 'Lỗi sao chép' : 'Sao chép'}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}
      <pre
        className={`ui-code-card__pre ${effectiveWordWrap ? 'ui-code-card__pre--wrap' : 'ui-code-card__pre--nowrap'}`.trim()}
      >
        {isSql ? <SqlHighlighted value={code} /> : <code>{code}</code>}
      </pre>
      {expandedOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="ui-code-modal-backdrop no-print"
            onClick={(e) => {
              if (e.target === e.currentTarget) setExpandedOpen(false);
            }}
          >
            <CodeExampleModalContent
              title={resolvedExpandTitle}
              dialectBadge={dialectBadge}
              code={code}
              isSql={isSql}
              wordWrap={modalWordWrap}
              copyState={copyState}
              onToggleWordWrap={() => setModalWordWrap((prev) => !prev)}
              onCopy={() => void handleCopy()}
              onClose={() => setExpandedOpen(false)}
              titleId={modalTitleId}
              modalRef={modalRef}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
