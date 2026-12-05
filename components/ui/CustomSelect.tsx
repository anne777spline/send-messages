'use client';

import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Check } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

interface CustomSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  isDark: boolean;
  disabled?: boolean;
  size?: 'md' | 'sm';
  accentSuccess?: boolean;
  className?: string;
  ariaLabel?: string;
}

export default function CustomSelect({
  value,
  options,
  onChange,
  isDark,
  disabled = false,
  size = 'md',
  accentSuccess = false,
  className = '',
  ariaLabel,
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const el = containerRef.current;
    if (!el || typeof window === 'undefined') return;

    const rect = el.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const estimatedHeight = Math.min(options.length * 38 + 12, 256);
    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    const alignRight = rect.left + Math.max(rect.width, 200) > viewportW - 12;

    const nextStyle: React.CSSProperties = {
      position: 'fixed',
      minWidth: rect.width,
      maxWidth: Math.min(280, viewportW - 24),
      maxHeight: openUpward
        ? Math.min(256, Math.max(120, spaceAbove - 6))
        : Math.min(256, Math.max(120, spaceBelow - 6)),
    };

    if (openUpward) {
      nextStyle.bottom = viewportH - rect.top + 6;
    } else {
      nextStyle.top = rect.bottom + 6;
    }

    if (alignRight) {
      nextStyle.right = Math.max(12, viewportW - rect.right);
    } else {
      nextStyle.left = Math.max(12, rect.left);
    }

    setMenuStyle(nextStyle);
  }, [options.length]);

  useLayoutEffect(() => {
    if (open) {
      updatePosition();
    }
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    function handleOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    }

    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }

    function handleScroll(e: Event) {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || rect.bottom < 0 || rect.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      updatePosition();
    }

    function handleResize() {
      updatePosition();
    }

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleScroll, { capture: true });
      window.removeEventListener('resize', handleResize);
    };
  }, [open, updatePosition]);

  const selected = options.find((o) => o.value === value) || options[0];
  const heightCls = size === 'sm' ? 'h-9 px-3 text-[13px]' : 'h-10 px-3.5 text-sm';

  const triggerSurface = accentSuccess
    ? isDark
      ? 'bg-[#89c900]/15 border-[#89c900]/40 text-[#d8e454] hover:border-[#89c900]/60'
      : 'bg-[#89c900]/15 border-[#4b7000]/30 text-[#4b7000] hover:border-[#4b7000]/50'
    : isDark
    ? 'bg-[#181818] border-white/[0.10] text-white hover:border-white/[0.20]'
    : 'bg-white border-slate-900/[0.10] text-slate-900 hover:border-slate-900/[0.20] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';

  const handleToggle = () => {
    if (disabled) return;
    if (!open) {
      updatePosition();
    }
    setOpen((prev) => !prev);
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={handleToggle}
        className={`w-full ${heightCls} rounded-[10px] border flex items-center justify-between gap-2 font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 disabled:opacity-50 cursor-pointer ${triggerSurface}`}
      >
        <span className="truncate">{selected?.label ?? ''}</span>
        <ChevronDown
          className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          } ${
            accentSuccess
              ? isDark
                ? 'text-[#d8e454]'
                : 'text-[#4b7000]'
              : isDark
              ? 'text-[#a3a3a3]'
              : 'text-slate-400'
          }`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={menuStyle}
            className={`w-max rounded-xl border py-1.5 z-[9999] overflow-y-auto ${
              isDark
                ? 'bg-[#222222] border-white/[0.10] shadow-[0_12px_32px_rgba(0,0,0,0.48)]'
                : 'bg-white border-slate-900/[0.08] shadow-[0_8px_24px_-4px_rgba(15,23,42,0.12),0_2px_6px_rgba(15,23,42,0.06)]'
            }`}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-2 text-sm flex items-center justify-between gap-3 transition cursor-pointer ${
                    isSelected
                      ? isDark
                        ? 'bg-blue-500/15 text-blue-400 font-semibold'
                        : 'bg-blue-50 text-blue-600 font-semibold'
                      : isDark
                      ? 'text-[#e5e5e5] hover:bg-white/[0.05]'
                      : 'text-slate-700 hover:bg-slate-900/[0.03]'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check className="w-4 h-4 text-blue-500 shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
