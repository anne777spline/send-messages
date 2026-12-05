'use client';

import React, { useState } from 'react';
import { X, Download, Copy, Check, ExternalLink } from 'lucide-react';
import type { MediatorItem } from './MediatorFormModal';

interface MediatorQrModalProps {
  mediator: MediatorItem | null;
  isDark: boolean;
  onClose: () => void;
}

export default function MediatorQrModal({ mediator, isDark, onClose }: MediatorQrModalProps) {
  const [copied, setCopied] = useState(false);

  if (!mediator) return null;

  const qrImgUrl = `/api/mediators/${mediator.id}/qr?format=png`;
  const qrDownloadUrl = `/api/mediators/${mediator.id}/qr?format=png&download=1`;
  const cleanPhoneDigits = mediator.phone_number.replace(/\D/g, '');
  const shareText = encodeURIComponent(
    `Hello ${mediator.name}, here is your permanent referral QR link: ${mediator.qr_url}`
  );
  const waShareUrl = `https://wa.me/${cleanPhoneDigits}?text=${shareText}`;

  const handleCopy = () => {
    navigator.clipboard.writeText(mediator.qr_url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-md p-4">
      <div
        className={`w-full max-w-sm rounded-2xl p-6 border space-y-5 ${
          isDark
            ? 'bg-[#222222] border-white/[0.10] text-[#e5e5e5] shadow-[0_24px_64px_rgba(0,0,0,0.55)]'
            : 'bg-white border-slate-900/[0.08] text-slate-900 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.18)]'
        }`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2
              className={`text-lg font-semibold tracking-[-0.015em] ${
                isDark ? 'text-white' : 'text-slate-950'
              }`}
            >
              Permanent Referral QR
            </h2>
            <p className={`text-xs mt-1 ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
              Screenshot and reuse indefinitely. Never expires.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`w-9 h-9 rounded-[10px] flex items-center justify-center transition cursor-pointer ${
              isDark
                ? 'text-[#a3a3a3] hover:text-white hover:bg-white/[0.06]'
                : 'text-slate-400 hover:text-slate-900 hover:bg-slate-900/[0.04]'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* High-contrast screenshot-ready white card */}
        <div className="bg-white rounded-xl p-5 border border-slate-900/[0.08] flex flex-col items-center text-center space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrImgUrl}
            alt={`QR code for ${mediator.name}`}
            className="w-56 h-56 object-contain"
          />
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-slate-950">{mediator.name}</p>
            {mediator.building_label && (
              <p className="text-xs text-slate-600">{mediator.building_label}</p>
            )}
          </div>
        </div>

        <div
          className={`flex items-center justify-between gap-2 px-3.5 h-10 rounded-[10px] border text-xs ${
            isDark
              ? 'bg-[#181818] border-white/[0.10] text-[#d4d4d4]'
              : 'bg-slate-50 border-slate-900/[0.08] text-slate-700'
          }`}
        >
          <span className="font-mono truncate">{mediator.qr_url}</span>
          <button
            type="button"
            onClick={handleCopy}
            className={`w-8 h-8 rounded-lg shrink-0 flex items-center justify-center transition cursor-pointer ${
              isDark ? 'hover:bg-white/[0.08] text-white' : 'hover:bg-slate-200/70 text-slate-800'
            }`}
            title="Copy QR URL"
          >
            {copied ? (
              <Check className="w-4 h-4 text-emerald-500" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <a
            href={qrDownloadUrl}
            className="h-10 bg-[#89c900] hover:bg-[#7bb700] active:scale-[0.99] text-[#0a0a0a] font-semibold px-3 rounded-[10px] text-sm flex items-center justify-center gap-2 transition"
          >
            <Download className="w-4 h-4" />
            <span>Download</span>
          </a>
          <a
            href={waShareUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`h-10 font-medium px-3 rounded-[10px] text-sm flex items-center justify-center gap-2 border transition ${
              isDark
                ? 'bg-[#2a2a2a] hover:bg-[#333333] border-white/[0.10] text-white'
                : 'bg-slate-900 hover:bg-black border-transparent text-white'
            }`}
          >
            <ExternalLink className="w-4 h-4" />
            <span>WhatsApp</span>
          </a>
        </div>
      </div>
    </div>
  );
}
