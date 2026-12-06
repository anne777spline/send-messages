'use client';

import React, { useEffect, useState } from 'react';
import { Download, Share, X, PlusSquare } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface InstallAppPromptProps {
  variant?: 'compact' | 'banner';
  darkMode?: boolean;
}

export function InstallAppPrompt({
  variant = 'compact',
  darkMode = false,
}: InstallAppPromptProps) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(true);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Register no-cache Service Worker for PWA installability
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Non-blocking: browsers that restrict SW still work via iOS Add to Home Screen
      });
    }

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;
    setIsStandalone(standalone);

    const ua = window.navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;
    const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
    setIsIosSafari(ios && isSafari);

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  if (isStandalone || dismissed) return null;
  if (!deferredPrompt && !isIosSafari) return null;

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferredPrompt(null);
      }
      return;
    }
    if (isIosSafari) {
      setShowIosGuide(true);
    }
  };

  if (variant === 'compact') {
    return (
      <>
        <button
          type="button"
          onClick={handleInstallClick}
          className={`inline-flex items-center gap-1.5 h-10 px-3 rounded-xl text-[13px] font-medium transition-colors border ${
            darkMode
              ? 'bg-[#222222] border-white/[0.1] text-[#d4d4d4] hover:bg-[#2a2a2a]'
              : 'bg-white border-black/[0.08] text-[#1d1d1f] hover:bg-[#f5f5f7]'
          }`}
          title="Install Broker Assistant on your device"
        >
          <Download className="w-4 h-4 text-[#888888]" />
          <span className="hidden sm:inline">Install App</span>
        </button>

        {showIosGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4"
            onClick={() => setShowIosGuide(false)}
          >
            <div
              className={`w-full max-w-sm rounded-2xl p-6 border ${
                darkMode
                  ? 'bg-[#222222] border-white/[0.1] text-white'
                  : 'bg-white border-black/[0.08] text-[#1d1d1f]'
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-[16px] font-semibold">Add to Home Screen</h3>
                <button
                  type="button"
                  onClick={() => setShowIosGuide(false)}
                  className="p-1.5 rounded-lg text-[#888888] hover:opacity-80"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className={`text-[14px] leading-relaxed mb-4 ${darkMode ? 'text-[#a3a3a3]' : 'text-[#52525b]'}`}>
                Install Broker Assistant on your iPhone for instant one-tap access:
              </p>
              <ol className="space-y-3 text-[14px]">
                <li className="flex items-center gap-3">
                  <span className="flex items-center justify-center w-7 h-7 rounded-lg bg-[#89c900]/15 text-[#4b7000] dark:text-[#89c900] font-semibold text-[13px]">
                    1
                  </span>
                  <span className="flex items-center gap-1.5">
                    Tap the <Share className="w-4 h-4 inline text-[#888888]" /> <strong>Share</strong> button in Safari
                  </span>
                </li>
                <li className="flex items-center gap-3">
                  <span className="flex items-center justify-center w-7 h-7 rounded-lg bg-[#89c900]/15 text-[#4b7000] dark:text-[#89c900] font-semibold text-[13px]">
                    2
                  </span>
                  <span className="flex items-center gap-1.5">
                    Select <PlusSquare className="w-4 h-4 inline text-[#888888]" /> <strong>Add to Home Screen</strong>
                  </span>
                </li>
              </ol>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className={`rounded-2xl p-4 border flex items-center justify-between gap-3 ${
        darkMode
          ? 'bg-[#222222] border-white/[0.1] text-white'
          : 'bg-white border-transparent shadow-[0_2px_10px_rgba(0,0,0,0.03)] text-[#1d1d1f]'
      }`}
    >
      <div className="min-w-0">
        <p className="text-[14px] font-semibold leading-snug">Install on your phone</p>
        <p className={`text-[12px] mt-0.5 ${darkMode ? 'text-[#a3a3a3]' : 'text-[#52525b]'}`}>
          {isIosSafari
            ? 'Tap Share, then "Add to Home Screen" for instant access.'
            : 'Keep your QR code and referrals one tap away.'}
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {deferredPrompt ? (
          <button
            type="button"
            onClick={handleInstallClick}
            className="h-9 px-3.5 rounded-xl text-[13px] font-semibold bg-[#89c900] text-[#111111] hover:bg-[#7bb500] transition-colors"
          >
            Install
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setShowIosGuide(true)}
            className="h-9 px-3.5 rounded-xl text-[13px] font-semibold bg-[#89c900] text-[#111111] hover:bg-[#7bb500] transition-colors"
          >
            How to
          </button>
        )}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="p-1.5 rounded-lg text-[#888888] hover:opacity-80"
          aria-label="Dismiss install banner"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className={`w-full max-w-sm rounded-2xl p-6 border ${
              darkMode
                ? 'bg-[#222222] border-white/[0.1] text-white'
                : 'bg-white border-black/[0.08] text-[#1d1d1f]'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[16px] font-semibold">Add to Home Screen</h3>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="p-1.5 rounded-lg text-[#888888] hover:opacity-80"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <ol className="space-y-3 text-[14px]">
              <li className="flex items-center gap-3">
                <span className="flex items-center justify-center w-7 h-7 rounded-lg bg-[#89c900]/15 text-[#4b7000] font-semibold text-[13px]">
                  1
                </span>
                <span className="flex items-center gap-1.5">
                  Tap <Share className="w-4 h-4 inline text-[#888888]" /> <strong>Share</strong> in Safari
                </span>
              </li>
              <li className="flex items-center gap-3">
                <span className="flex items-center justify-center w-7 h-7 rounded-lg bg-[#89c900]/15 text-[#4b7000] font-semibold text-[13px]">
                  2
                </span>
                <span className="flex items-center gap-1.5">
                  Tap <PlusSquare className="w-4 h-4 inline text-[#888888]" /> <strong>Add to Home Screen</strong>
                </span>
              </li>
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
