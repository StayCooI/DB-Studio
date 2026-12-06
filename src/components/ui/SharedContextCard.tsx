import { useState } from 'react';
import { ChevronDown, ChevronRight, Layers } from 'lucide-react';
import { FINAL_SHARED_CONTEXTS_BY_ID } from '@/data/finalTheoryBank';
import { Button } from '@/components/ui/Button';
import { MathText } from '@/components/ui/MathText';
import { QuestionTablesBlock } from '@/components/ui/QuestionTablesBlock';
import { QuestionVisualPanel } from '@/components/ui/QuestionVisualPanel';

export function getDeduplicatedQuestionVisualIds(
  questionVisualIds?: string[],
  sharedContextId?: string | null,
): string[] {
  if (!questionVisualIds || questionVisualIds.length === 0) return [];
  const sharedIds = new Set(
    sharedContextId ? FINAL_SHARED_CONTEXTS_BY_ID[sharedContextId]?.visualAssetIds ?? [] : [],
  );
  return questionVisualIds.filter((id) => !sharedIds.has(id));
}

export function SharedContextCard({
  contextId,
  compact = false,
  defaultCollapsed = false,
}: {
  contextId?: string | null;
  compact?: boolean;
  defaultCollapsed?: boolean;
}) {
  const ctx = contextId ? FINAL_SHARED_CONTEXTS_BY_ID[contextId] : undefined;
  const [collapsed, setCollapsed] = useState(defaultCollapsed);

  if (!ctx) return null;

  return (
    <section className="shared-context-card" aria-label={ctx.title}>
      <div className="shared-context-card__header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
          <Layers size={14} aria-hidden="true" />
          <span className="shared-context-card__title">{ctx.title}</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          <span>{collapsed ? 'Mở ngữ cảnh' : 'Thu gọn'}</span>
        </Button>
      </div>

      {!collapsed && (
        <div className="shared-context-card__body">
          {ctx.description && (
            <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {ctx.description}
            </p>
          )}
          <div style={{ fontSize: compact ? 'var(--text-xs)' : 'var(--text-sm)' }}>
            <MathText text={ctx.schemaText} />
          </div>
          <QuestionTablesBlock tables={ctx.tableData} />
          <QuestionVisualPanel assetIds={ctx.visualAssetIds} compact />
        </div>
      )}
    </section>
  );
}
