import { useState } from 'react';
import { ChevronDown, ChevronRight, FileEdit } from 'lucide-react';

interface CollapsibleScratchpadProps {
  id: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}

export function CollapsibleScratchpad({
  id,
  label = 'Vùng nháp (tự động lưu)',
  value,
  onChange,
  placeholder = 'Ghi các bước tính trung gian...',
  rows = 3,
}: CollapsibleScratchpadProps) {
  const [open, setOpen] = useState(false);
  const hasDraft = value.trim().length > 0;

  return (
    <div className="collapsible-scratchpad">
      <button
        type="button"
        className="collapsible-scratchpad__toggle"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="collapsible-scratchpad__left">
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <FileEdit size={13} aria-hidden="true" />
          <span>{label}</span>
        </span>
        {hasDraft && <span className="collapsible-scratchpad__badge">Đã ghi nháp</span>}
      </button>
      {open && (
        <div id={`${id}-panel`} className="collapsible-scratchpad__body">
          <textarea
            id={id}
            className="ui-textarea font-mono"
            rows={rows}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
          />
        </div>
      )}
    </div>
  );
}
