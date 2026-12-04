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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div
        className={`w-full max-w-sm rounded-3xl p-6 border shadow-2xl space-y-5 ${
          isDark
            ? 'bg-[#222222] border-[#333333] text-[#e1e1e1]'
            : 'bg-white border-gray-200 text-gray-900'
        }`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-950'}`}>
              Permanent Referral QR
            </h2>
            <p className={`text-xs mt-0.5 ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
              The mediator can screenshot and reuse this QR indefinitely.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`p-1.5 rounded-xl transition cursor-pointer ${
              isDark
                ? 'text-[#888888] hover:text-white hover:bg-[#2a2a2a]'
                : 'text-gray-400 hover:text-gray-900 hover:bg-gray-100'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* High-contrast screenshot-ready white card */}
        <div className="bg-white rounded-2xl p-5 border border-gray-200 flex flex-col items-center text-center space-y-3 shadow-inner">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrImgUrl}
            alt={`QR code for ${mediator.name}`}
            className="w-56 h-56 object-contain"
          />
          <div className="space-y-0.5">
            <p className="text-sm font-bold text-gray-950">{mediator.name}</p>
            {mediator.building_label && (
              <p className="text-xs text-gray-500">{mediator.building_label}</p>
            )}
          </div>
        </div>

        <div
          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
            isDark
              ? 'bg-[#181818] border-[#333333] text-[#aaaaaa]'
              : 'bg-gray-50 border-gray-200 text-gray-600'
          }`}
        >
          <span className="font-mono truncate">{mediator.qr_url}</span>
          <button
            type="button"
            onClick={handleCopy}
            className={`p-1.5 rounded-lg shrink-0 transition cursor-pointer ${
              isDark ? 'hover:bg-[#2a2a2a] text-white' : 'hover:bg-gray-200 text-gray-800'
            }`}
            title="Copy QR URL"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <a
            href={qrDownloadUrl}
            className="bg-[#89c900] hover:bg-[#7bb700] text-gray-950 font-semibold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition shadow-sm"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download PNG</span>
          </a>
          <a
            href={waShareUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`font-medium py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 border transition ${
              isDark
                ? 'bg-[#2a2a2a] hover:bg-[#333333] border-[#3a3a3a] text-white'
                : 'bg-gray-900 hover:bg-black border-transparent text-white'
            }`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>WhatsApp</span>
          </a>
        </div>
      </div>
    </div>
  );
}
