'use client';

import React, { useState, useRef, useEffect } from 'react';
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
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const selected = options.find((o) => o.value === value) || options[0];
  const heightCls = size === 'sm' ? 'h-9 px-3 text-[13px]' : 'h-10 px-3.5 text-sm';

  const triggerSurface = accentSuccess
    ? isDark
      ? 'bg-[#89c900]/15 border-[#89c900]/40 text-[#d8e454] hover:border-[#89c900]/60'
      : 'bg-[#89c900]/15 border-[#4b7000]/30 text-[#4b7000] hover:border-[#4b7000]/50'
    : isDark
    ? 'bg-[#181818] border-white/[0.10] text-white hover:border-white/[0.20]'
    : 'bg-white border-slate-900/[0.10] text-slate-900 hover:border-slate-900/[0.20] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => !disabled && setOpen((prev) => !prev)}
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

      {open && (
        <div
          className={`absolute left-0 top-full mt-1.5 min-w-full w-max max-w-[280px] rounded-xl border py-1.5 z-50 max-h-64 overflow-y-auto ${
            isDark
              ? 'bg-[#222222] border-white/[0.10] shadow-[0_12px_32px_rgba(0,0,0,0.48)]'
              : 'bg-white border-slate-900/[0.08] shadow-[0_4px_16px_-2px_rgba(15,23,42,0.10),0_1px_3px_rgba(15,23,42,0.06)]'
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
        </div>
      )}
    </div>
  );
}
