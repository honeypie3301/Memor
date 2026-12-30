import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [highlightIdx, setHighlightIdx] = useState<number>(-1);

  useLayoutEffect(() => {
    if (!menu) return;
    const margin = 8;
    const el = menuRef.current;
    const width = el?.offsetWidth ?? 230;
    const height = el?.offsetHeight ?? 160;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const clampedX = menu.x + width + margin > vw ? Math.max(margin, menu.x - width) : Math.max(margin, menu.x);
    const clampedY = menu.y + height + margin > vh ? Math.max(margin, menu.y - height) : Math.max(margin, menu.y);
    setCoords({ x: clampedX, y: clampedY });
    setHighlightIdx(-1);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const enabledIndices = menu.items
      .map((item, idx) => (!item.disabled ? idx : -1))
      .filter((i) => i !== -1);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (enabledIndices.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const curPos = enabledIndices.indexOf(highlightIdx);
        setHighlightIdx(enabledIndices[(curPos + 1) % enabledIndices.length]);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const curPos = enabledIndices.indexOf(highlightIdx);
        setHighlightIdx(
          enabledIndices[(curPos - 1 + enabledIndices.length) % enabledIndices.length]
        );
      } else if (e.key === 'Home') {
        e.preventDefault();
        setHighlightIdx(enabledIndices[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        setHighlightIdx(enabledIndices[enabledIndices.length - 1]);
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (highlightIdx >= 0 && menu.items[highlightIdx] && !menu.items[highlightIdx].disabled) {
          e.preventDefault();
          menu.items[highlightIdx].onSelect();
          onClose();
        }
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onDismiss = () => onClose();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [menu, highlightIdx, onClose]);

  if (!menu) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      style={
        {
          '--menu-x': `${coords.x}px`,
          '--menu-y': `${coords.y}px`,
        } as React.CSSProperties
      }
      className="fixed left-[var(--menu-x)] top-[var(--menu-y)] z-50 min-w-[220px] max-w-[280px] border border-neutral-700 bg-black py-1 shadow-[0_12px_32px_rgba(0,0,0,0.85)] focus:outline-none select-none"
    >
      {menu.items.map((item, idx) => {
        const isActive = idx === highlightIdx && !item.disabled;
        return (
          <div key={item.id}>
            {item.separatorBefore && <div role="separator" className="my-1 h-px bg-neutral-800" />}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onMouseEnter={() => {
                if (!item.disabled) setHighlightIdx(idx);
              }}
              onClick={() => {
                if (item.disabled) return;
                item.onSelect();
                onClose();
              }}
              className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-4 transition-colors ${
                item.disabled
                  ? 'text-neutral-600 cursor-not-allowed'
                  : isActive
                    ? 'bg-white text-black cursor-pointer'
                    : 'bg-black text-neutral-200 hover:bg-white hover:text-black cursor-pointer'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-3 shrink-0 flex items-center justify-center">
                  {item.checked && <Check className="w-3 h-3" strokeWidth={2.5} />}
                </span>
                <span className="truncate">{item.label}</span>
              </span>
              {item.shortcut && (
                <span
                  className={`font-mono text-[10px] shrink-0 ${
                    item.disabled
                      ? 'text-neutral-700'
                      : isActive
                        ? 'text-neutral-700'
                        : 'text-neutral-500'
                  }`}
                >
                  {item.shortcut}
                </span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
