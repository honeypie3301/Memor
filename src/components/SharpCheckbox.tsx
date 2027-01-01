import { Check } from 'lucide-react';

interface SharpCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean, shiftKey: boolean) => void;
  label?: string;
  ariaLabel?: string;
  bordered?: boolean;
  className?: string;
  disabled?: boolean;
  id?: string;
}

export function SharpCheckbox({
  checked,
  onChange,
  label,
  ariaLabel,
  bordered = false,
  className = '',
  disabled = false,
  id,
}: SharpCheckboxProps) {
  const baseClass = bordered
    ? 'h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 cursor-pointer select-none disabled:opacity-40 disabled:cursor-not-allowed'
    : 'inline-flex items-center gap-2 cursor-pointer select-none text-left disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <button
      id={id}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel ?? label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked, e.shiftKey);
      }}
      className={`${baseClass} ${className}`}
    >
      <span
        className={`w-3.5 h-3.5 shrink-0 border flex items-center justify-center transition-colors ${
          checked
            ? 'border-white bg-white text-black'
            : 'border-neutral-600 bg-black text-transparent hover:border-neutral-300'
        }`}
      >
        <Check className="w-2.5 h-2.5" strokeWidth={3} />
      </span>
      {label ? <span>{label}</span> : null}
    </button>
  );
}
