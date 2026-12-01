import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  mono?: boolean;
}

export function Input({ label, hint, mono, id, className = '', ...rest }: InputProps) {
  return (
    <label className="ui-field" htmlFor={id}>
      {label && <span className="ui-field-label">{label}</span>}
      <input
        id={id}
        className={`ui-input ${mono ? 'ui-input--mono' : ''} ${className}`.trim()}
        {...rest}
      />
      {hint && <span className="ui-field-hint">{hint}</span>}
    </label>
  );
}

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
  mono?: boolean;
}

export function Textarea({ label, hint, mono, id, className = '', ...rest }: TextareaProps) {
  return (
    <label className="ui-field" htmlFor={id}>
      {label && <span className="ui-field-label">{label}</span>}
      <textarea
        id={id}
        className={`ui-textarea ${mono ? 'ui-textarea--mono' : ''} ${className}`.trim()}
        {...rest}
      />
      {hint && <span className="ui-field-hint">{hint}</span>}
    </label>
  );
}

interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  options: SelectOption[];
}

export function Select({ label, options, id, className = '', ...rest }: SelectProps) {
  return (
    <label className="ui-field" htmlFor={id}>
      {label && <span className="ui-field-label">{label}</span>}
      <select id={id} className={`ui-select ${className}`.trim()} {...rest}>
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  );
}
