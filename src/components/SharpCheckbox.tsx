import { Check } from 'lucide-react';

interface SharpCheckboxProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  id?: string;
}

export function SharpCheckbox({ checked, onChange, ariaLabel, id }: SharpCheckboxProps) {
  return (
    <button
      id={id}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={`w-3.5 h-3.5 shrink-0 border flex items-center justify-center transition-colors cursor-pointer ${
        checked
          ? 'border-white bg-white text-black'
          : 'border-neutral-600 bg-black text-transparent hover:border-neutral-300'
      }`}
    >
      <Check className="w-2.5 h-2.5" strokeWidth={3} />
    </button>
  );
}
