'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import {
  Search,
  Building2,
  UserCheck,
  Send,
  RefreshCw,
  CheckCircle,
  Upload,
  FileText,
  X,
  Copy,
  Check,
  AlertCircle,
  LogOut,
  Smartphone,
  ShieldCheck,
  QrCode as QrCodeIcon,
  MessageSquare,
  Users,
  CheckCheck,
  ArrowRight,
  Sun,
  Moon,
  ChevronDown
} from 'lucide-react';
import { createClientBrowser } from '@/lib/supabaseBrowser';

import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';
import AiImportModal from '@/components/AiImportModal';
import type { DetectedSchema } from '@/app/api/import/detect-schema/route';

type WhatsAppStatus = 'not_created' | 'connecting' | 'connected' | 'disconnected' | 'error';

function formatRoomLabel(val: string): string {
  if (!val) return '';
  const trimmed = String(val).trim();
  const lower = trimmed.toLowerCase();

  // If empty or literal string "null", "undefined", "none", "n/a", "-"
  if (
    !trimmed ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'none' ||
    lower === 'n/a' ||
    lower === '-' ||
    lower === 'nan'
  ) {
    return '';
  }

  // If already contains descriptive words (room, bed, studio, office, retail, etc.)
  if (
    lower.includes('room') ||
    lower.includes('bed') ||
    lower.includes('studio') ||
    lower.includes('office') ||
    lower.includes('unit') ||
    lower.includes('retail') ||
    lower.includes('floor') ||
    lower.includes('club') ||
    lower.includes('hotel') ||
    lower.includes('apartment') ||
    lower.includes('villa') ||
    lower.includes('penthouse') ||
    lower.includes('duplex') ||
    lower.includes('townhouse') ||
    lower.includes('shop') ||
    lower.includes('warehouse')
  ) {
    return trimmed;
  }

  // If it's a pure number like "1", "2", "3", "45", etc.
  const num = parseInt(trimmed, 10);
  if (!isNaN(num) && String(num) === trimmed) {
    if (num === 0) return 'Studio';
    if (num === 1) return '1 Room';
    return `${num} Rooms`;
  }

  return `${trimmed} Rooms`;
}

export default function Home() {
  const [supabase] = useState(() => createClientBrowser());
  const [session, setSession] = useState<any>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [showLoginModal, setShowLoginModal] = useState<boolean>(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedTheme = localStorage.getItem('broker_assistant_theme') as 'light' | 'dark' | null;
      const initial = savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : 'light';
      setTheme(initial);
      if (initial === 'dark') {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    }
  }, []);

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    if (typeof window !== 'undefined') {
      localStorage.setItem('broker_assistant_theme', nextTheme);
      if (nextTheme === 'dark') {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    }
  };

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('login') === 'true') {
        setShowLoginModal(true);
      }
    }
  }, []);

  // WhatsApp Connection State
  const [waStatus, setWaStatus] = useState<WhatsAppStatus>('not_created');
  const [waInstanceName, setWaInstanceName] = useState<string>('');
  const [waQrCode, setWaQrCode] = useState<string | null>(null);
  const [waQrExpiresAt, setWaQrExpiresAt] = useState<number | null>(null);
  const [waQrCountdown, setWaQrCountdown] = useState<number>(0);
  const [waLoading, setWaLoading] = useState<boolean>(false);
  const [waError, setWaError] = useState<string | null>(null);

  // Properties & Messaging State
  const [areas, setAreas] = useState<string[]>([]);
  const [selectedArea, setSelectedArea] = useState<string>('');
  const [isAreaOpen, setIsAreaOpen] = useState<boolean>(false);
  const [areaSearch, setAreaSearch] = useState<string>('');
  const [areasLoading, setAreasLoading] = useState<boolean>(false);
  const areaDropdownRef = useRef<HTMLDivElement>(null);

  const [buildings, setBuildings] = useState<string[]>([]);
  const [selectedBuilding, setSelectedBuilding] = useState<string>('');
  const [isBuildingOpen, setIsBuildingOpen] = useState<boolean>(false);
  const [buildingSearch, setBuildingSearch] = useState<string>('');
  const [roomsOptions, setRoomsOptions] = useState<string[]>([]);
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [roomsLoading, setRoomsLoading] = useState<boolean>(false);
  const [isRoomsOpen, setIsRoomsOpen] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const buildingDropdownRef = useRef<HTMLDivElement>(null);
  const roomsDropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdowns when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (areaDropdownRef.current && !areaDropdownRef.current.contains(event.target as Node)) {
        setIsAreaOpen(false);
      }
      if (buildingDropdownRef.current && !buildingDropdownRef.current.contains(event.target as Node)) {
        setIsBuildingOpen(false);
      }
      if (roomsDropdownRef.current && !roomsDropdownRef.current.contains(event.target as Node)) {
        setIsRoomsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);
  const [template, setTemplate] = useState<string>(
    "Good day {owner_name}, I hope you're doing well. Reaching out regarding your property in {building_name} (Unit {unit_number})."
  );
  const [results, setResults] = useState<any[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState<boolean>(false);
  const [buildingsLoading, setBuildingsLoading] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<string>('');
  const [dispatchResult, setDispatchResult] = useState<any>(null);
  const [importResult, setImportResult] = useState<any>(null);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Universal AI Import Modal State
  const [aiModalOpen, setAiModalOpen] = useState<boolean>(false);
  const [csvCleanLines, setCsvCleanLines] = useState<string[]>([]);
  const [csvFileName, setCsvFileName] = useState<string>('');
  const [detectedSchema, setDetectedSchema] = useState<DetectedSchema | null>(null);
  const [aiProvider, setAiProvider] = useState<string>('mistral-ai');

  // 1. Session Check, URL Code Handler & Auth Listener
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      if (code) {
        window.location.href = `/api/auth/callback?code=${code}`;
        return;
      }
    }

    const checkSessionWithTimeout = async () => {
      try {
        const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve({ data: { session: null } }), 3000));
        const sessionPromise = supabase.auth.getSession();
        const { data: { session: s } } = await Promise.race([sessionPromise, timeoutPromise]) as any;
        setSession(s);
      } catch (err) {
        console.error("Error getting session:", err);
        setSession(null);
      } finally {
        setAuthChecking(false);
      }
    };
    checkSessionWithTimeout();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      setAuthChecking(false);
    });

    return () => subscription.unsubscribe();
  }, [supabase]);

  // 2. Fetch WhatsApp Status
  const checkWhatsAppStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/status');
      if (res.ok) {
        const data = await res.json();
        if (data.instanceName) setWaInstanceName(data.instanceName);

        // Si hay un QR activo mostrándose, solo actualizar si ya se conectó
        // (evita que el polling borre el QR antes de que el usuario lo escanee)
        setWaStatus(prev => {
          if (prev === 'connecting' && data.status !== 'connected') return prev;
          return data.status;
        });

        if (data.status === 'connected') {
          setWaQrCode(null);
          setWaQrExpiresAt(null);
        }
      }
    } catch (err) {
      console.error('Error fetching WhatsApp status:', err);
    }
  }, []);

  // 3. Polling WhatsApp Status when connecting
  useEffect(() => {
    if (!session) return;
    checkWhatsAppStatus();

    let interval: NodeJS.Timeout | null = null;
    if (waStatus === 'connecting') {
      interval = setInterval(() => {
        checkWhatsAppStatus();
      }, 5000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [session, waStatus, checkWhatsAppStatus]);

  // 4. QR Countdown Timer
  useEffect(() => {
    if (!waQrExpiresAt) {
      setWaQrCountdown(0);
      return;
    }

    const updateTimer = () => {
      const rem = Math.max(0, Math.floor((waQrExpiresAt - Date.now()) / 1000));
      setWaQrCountdown(rem);
      if (rem === 0) {
        setWaQrCode(null);
        setWaQrExpiresAt(null);
      }
    };

    updateTimer();
    const timer = setInterval(updateTimer, 1000);
    return () => clearInterval(timer);
  }, [waQrExpiresAt]);

  // 5. Connect WhatsApp Action
  const handleConnectWhatsApp = async () => {
    setWaLoading(true);
    setWaError(null);
    try {
      const res = await fetch('/api/whatsapp/connect', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to connect WhatsApp');
      }

      setWaStatus(data.status);
      if (data.status === 'connected') {
        setWaQrCode(null);
        setWaQrExpiresAt(null);
      } else if (data.qrCode) {
        setWaQrCode(data.qrCode);
        const expTime = data.expiresAt ? new Date(data.expiresAt).getTime() : Date.now() + 60000;
        setWaQrExpiresAt(expTime);
      }
      if (data.instanceName) {
        setWaInstanceName(data.instanceName);
      }
    } catch (err: any) {
      setWaError(err.message || 'Error connecting to WhatsApp');
      setWaStatus('error');
    } finally {
      setWaLoading(false);
    }
  };

  // 6. Areas, Buildings & Rooms Loaders
  const loadAreas = useCallback(async () => {
    setAreasLoading(true);
    try {
      const res = await fetch('/api/properties?action=areas');
      const data = await res.json();
      if (data.success && Array.isArray(data.areas)) {
        setAreas(data.areas);
      }
    } catch (err) {
      console.error('Error loading areas:', err);
    } finally {
      setAreasLoading(false);
    }
  }, []);

  const loadBuildings = useCallback(async (areaFilter?: string) => {
    setBuildingsLoading(true);
    try {
      const url = areaFilter && areaFilter.trim()
        ? `/api/properties?action=buildings&area=${encodeURIComponent(areaFilter.trim())}`
        : '/api/properties?action=buildings';
      const res = await fetch(url);
      const data = await res.json();
      if (data.success && Array.isArray(data.buildings)) {
        setBuildings(data.buildings);
      }
    } catch (err) {
      console.error('Error loading buildings:', err);
    } finally {
      setBuildingsLoading(false);
    }
  }, []);

  const loadRooms = useCallback(async () => {
    setRoomsLoading(true);
    try {
      const res = await fetch('/api/properties?action=rooms');
      const data = await res.json();
      if (data.success && Array.isArray(data.rooms)) {
        const cleaned = data.rooms.filter((r: any) => {
          if (!r) return false;
          const lower = String(r).trim().toLowerCase();
          return (
            lower !== '' &&
            lower !== 'null' &&
            lower !== 'undefined' &&
            lower !== 'none' &&
            lower !== 'n/a' &&
            lower !== '-' &&
            lower !== 'nan'
          );
        });
        setRoomsOptions(cleaned);
      }
    } catch (err) {
      console.error('Error loading rooms:', err);
    } finally {
      setRoomsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session) {
      loadAreas();
      loadBuildings(selectedArea);
      loadRooms();
    }
  }, [session, selectedArea, loadAreas, loadBuildings, loadRooms]);

  // 7. Search Properties
  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLoading(true);
    setDispatchResult(null);
    setHasSearched(true);
    try {
      const params = new URLSearchParams();
      if (selectedArea.trim()) params.append('area', selectedArea.trim());
      if (selectedBuilding.trim()) params.append('building', selectedBuilding.trim());
      if (selectedRooms.length > 0) params.append('rooms', selectedRooms.join(','));
      if (searchTerm.trim()) params.append('search', searchTerm.trim());

      const res = await fetch(`/api/properties?${params.toString()}`);
      const data = await res.json();
      if (data.success) {
        const rows = data.data || [];
        setResults(rows);
        setSelectedIds(new Set(rows.map((r: any) => r.id)));
      } else {
        setResults([]);
        setSelectedIds(new Set());
      }
    } catch (err) {
      console.error('Error executing search:', err);
      setResults([]);
      setSelectedIds(new Set());
    } finally {
      setLoading(false);
    }
  };

  const handleClearFilters = () => {
    setSelectedArea('');
    setSelectedBuilding('');
    setSelectedRooms([]);
    setSearchTerm('');
    setResults([]);
    setSelectedIds(new Set());
    setHasSearched(false);
    setDispatchResult(null);
  };

  const toggleSelectRow = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === results.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(results.map(r => r.id)));
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadProgress('Reading file...');
    setImportResult(null);

    try {
      // 1. Read file text in the browser
      const rawText = await file.text();
      setUploadProgress('Cleaning empty rows...');

      // 2. Filter empty lines & Excel trailing comma lines (e.g. ,,,,,,,,,,,,,,,,,,,,,,,)
      const allLines = rawText.split(/\r?\n/);
      const cleanLines: string[] = [];

      for (let i = 0; i < allLines.length; i++) {
        const line = allLines[i].trim();
        if (!line) continue;
        if (line.replace(/,/g, '').trim().length === 0) continue;
        cleanLines.push(line);
      }

      if (cleanLines.length < 2) {
        throw new Error('No valid data records found in this CSV.');
      }

      // 3. Call Mistral AI to detect CSV schema and regional context
      setUploadProgress('AI analyzing columns...');
      const sampleLines = cleanLines.slice(0, 8);

      const detectRes = await fetch('/api/import/detect-schema', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sampleLines,
          fileName: file.name
        })
      });

      if (!detectRes.ok) {
        throw new Error(`Failed to analyze CSV structure (${detectRes.status})`);
      }

      const detectData = await detectRes.json();
      if (!detectData.success || !detectData.schema) {
        throw new Error(detectData.error || 'Could not detect CSV schema.');
      }

      setCsvCleanLines(cleanLines);
      setCsvFileName(file.name);
      setDetectedSchema(detectData.schema);
      setAiProvider(detectData.provider || 'mistral-ai');
      setAiModalOpen(true);
    } catch (err: any) {
      setImportResult({ success: false, error: err.message || 'Error analyzing CSV file' });
    } finally {
      setUploading(false);
      setUploadProgress('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAiImportSuccess = async (totalImported: number) => {
    setAiModalOpen(false);
    setCsvCleanLines([]);
    setImportResult({ success: true, total_processed: totalImported });
    await loadBuildings();
    await loadRooms();
    handleSearch();
  };

  const handleDispatch = async () => {
    if (selectedIds.size === 0) return;
    if (waStatus !== 'connected') {
      setDispatchResult({
        success: false,
        error: 'Please link your WhatsApp account before sending messages.'
      });
      return;
    }

    setSending(true);
    setDispatchResult(null);
    try {
      const res = await fetch('/api/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          area: selectedArea,
          building: selectedBuilding,
          phoneSearch: searchTerm,
          template,
          selectedIds: Array.from(selectedIds)
        })
      });
      const data = await res.json();
      setDispatchResult(data);
    } catch (err: any) {
      setDispatchResult({ success: false, error: err.message });
    } finally {
      setSending(false);
    }
  };

  const handleGoogleSignIn = async () => {
    await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/api/auth/callback`
      }
    });
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
  };

  const insertTag = (tag: string) => {
    setTemplate(prev => `${prev} {${tag}}`);
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedPhone(text);
    setTimeout(() => setCopiedPhone(null), 2000);
  };

  const isAllSelected = results.length > 0 && selectedIds.size === results.length;
  const isPartiallySelected = selectedIds.size > 0 && selectedIds.size < results.length;

  // --- Render Auth Loading ---
  if (authChecking) {
    return (
      <main className="min-h-screen bg-[#fafafa] flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 text-gray-500">
          <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
          <p className="text-sm font-medium">Checking session...</p>
        </div>
      </main>
    );
  }

  // --- Render Unauthenticated Landing Page (Matches Reference Photo Mood) ---
  if (!session) {
    return (
      <main className="min-h-screen lg:h-screen lg:max-h-screen bg-[#fafafd] text-gray-900 font-sans flex flex-col justify-between relative overflow-hidden">
        {/* Soft Pastel Color Blurs / Motes */}
        <div className="absolute -top-32 -left-32 w-[500px] h-[500px] bg-[#dbeafe]/70 rounded-full blur-[120px] pointer-events-none" />
        <div className="absolute top-10 left-1/3 -translate-x-1/2 w-[550px] h-[550px] bg-[#ffedd5]/80 rounded-full blur-[130px] pointer-events-none" />
        <div className="absolute -bottom-32 right-0 w-[520px] h-[520px] bg-[#fce7f3]/70 rounded-full blur-[130px] pointer-events-none" />

        {/* Top Navigation Bar */}
        <Navbar onLoginClick={() => setShowLoginModal(true)} />

        {/* Hero Section */}
        <section className="w-full max-w-7xl mx-auto px-6 py-2 md:py-6 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center relative z-10 flex-1 my-auto">

          {/* Left Column: Headline & Action */}
          <div className="lg:col-span-6 space-y-8">
            <h1 className="font-pagani text-4xl sm:text-5xl lg:text-6xl font-light text-gray-950 leading-[1.12] tracking-tight">
              An easier <br />
              <span className="font-serif-accent italic font-normal text-gray-950 text-[1.08em]">Direct Outreach</span> <br />
              <span className="font-normal text-gray-900">for Brokers</span>
            </h1>

            <p className="text-base sm:text-lg text-gray-600 max-w-lg font-normal leading-relaxed">
              Search building portfolios, contact property owners directly, and deliver personalized WhatsApp messages from your own number.
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4 pt-2">
              <button
                onClick={() => setShowLoginModal(true)}
                className="bg-gray-900 hover:bg-black text-white font-semibold px-8 py-4 rounded-2xl text-base flex items-center justify-center gap-3 transition shadow-xl hover:shadow-2xl cursor-pointer"
              >
                <span>Access Broker Portal</span>
                <ArrowRight className="w-5 h-5 text-gray-300" />
              </button>
            </div>

            {/* Social Proof Badges (Like in Photo) */}
            <div className="pt-6 border-t border-gray-200/60 flex items-center gap-8 text-xs text-gray-600">
              <div>
                <p className="text-lg font-bold text-gray-900">1-Click</p>
                <p className="text-gray-500">Bulk CSV Upload</p>
              </div>
              <div className="h-8 w-px bg-gray-200" />
              <div>
                <p className="text-lg font-bold text-gray-900">100%</p>
                <p className="text-gray-500">Private Account Data</p>
              </div>
            </div>
          </div>

          {/* Right Column: Organic Shapes & Black Card (Matches Photo Design) */}
          <div className="lg:col-span-6 relative flex justify-center items-center py-6">

            {/* Green Rounded Triangle/Blob #89c900 */}
            <div className="absolute -top-4 right-6 sm:right-12 w-72 h-72 sm:w-80 sm:h-80 bg-[#89c900] rounded-[70px] transform rotate-12 opacity-95 shadow-lg pointer-events-none transition-transform duration-700 hover:scale-105" />

            {/* Yellow Rounded Triangle/Blob #d8e454 */}
            <div className="absolute -bottom-4 left-6 sm:left-12 w-72 h-72 sm:w-80 sm:h-80 bg-[#d8e454] rounded-[70px] transform -rotate-12 opacity-95 shadow-lg pointer-events-none transition-transform duration-700 hover:scale-105" />

            {/* Black Card (#000000) Overlapping Shapes */}
            <div className="w-full max-w-[380px] bg-black text-white rounded-[36px] p-6 sm:p-7 shadow-2xl relative z-10 border border-gray-800 space-y-6">

              {/* Card Top Badge */}
              <div className="flex items-center justify-between border-b border-gray-800 pb-4">
                <div className="w-10 h-10 bg-blue-600 text-white rounded-xl flex items-center justify-center font-bold text-sm shadow-md">
                  <UserCheck className="w-5 h-5 text-white" />
                </div>
                <span className="bg-emerald-950 text-emerald-400 border border-emerald-800/80 px-3 py-1 rounded-full text-xs font-medium flex items-center gap-1.5">
                  <CheckCheck className="w-3.5 h-3.5" /> Ready
                </span>
              </div>

              {/* Card Message Preview */}
              <div className="space-y-3">
                <p className="text-xs text-gray-400 font-medium tracking-wide uppercase">WhatsApp Preview</p>
                <h3 className="text-2xl font-bold tracking-tight text-white leading-snug">
                  Direct Owner Outreach
                </h3>
                <p className="text-xs text-gray-300 leading-relaxed bg-gray-900/90 border border-gray-800 p-3.5 rounded-2xl">
                  &quot;Good day Sir, reaching out regarding your property in Binghatti Emerald (Unit 777).&quot;
                </p>
              </div>

              {/* Floating White Card (Like Reference Photo) */}
              <div className="bg-white text-gray-900 rounded-2xl p-3.5 shadow-xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center font-bold text-xs">
                    ✓
                  </div>
                  <div>
                    <p className="text-xs font-bold text-gray-900">Owner Verified</p>
                    <p className="text-[11px] text-gray-500 font-mono">+971 55 888 1111</p>
                  </div>
                </div>
                <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded font-semibold">Matched</span>
              </div>

              {/* Contacts Cards (White cards with photos as per design reference) */}
              <div className="space-y-2 pt-1">
                <p className="text-[11px] text-gray-400 font-medium tracking-wide">Selected Contacts</p>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { name: 'Steve', subtitle: 'Luma 21', img: '/landing/man-1.jpg' },
                    { name: 'Lahai', subtitle: 'Binghatti', img: '/landing/woman-1.jpg' },
                    { name: 'Jens', subtitle: 'JVC Tower', img: '/landing/man-2.jpg' }
                  ].map((c, i) => (
                    <div key={i} className="bg-white rounded-2xl p-2.5 flex flex-col items-center text-center shadow-lg border border-gray-100 transition-transform hover:-translate-y-0.5">
                      <div className="w-10 h-10 rounded-full overflow-hidden mb-1.5 ring-2 ring-emerald-500/20 shadow-inner">
                        <img src={c.img} alt={c.name} className="w-full h-full object-cover" />
                      </div>
                      <p className="text-xs font-bold text-gray-900 truncate w-full">{c.name}</p>
                      <p className="text-[10px] text-gray-500 font-medium truncate w-full">{c.subtitle}</p>
                    </div>
                  ))}
                </div>
              </div>

            </div>
          </div>
        </section>

        {/* Clean, Glassmorphism Login Modal */}
        {showLoginModal && (
          <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
            <div className="max-w-md w-full bg-white/95 backdrop-blur-xl border border-gray-100 rounded-3xl p-8 shadow-2xl relative space-y-6 text-gray-900">

              {/* Modal Close Button */}
              <button
                onClick={() => setShowLoginModal(false)}
                className="absolute top-5 right-5 text-gray-400 hover:text-gray-900 p-1.5 rounded-full hover:bg-gray-100 transition"
              >
                <X className="w-5 h-5" />
              </button>

              <div className="flex flex-col items-center text-center space-y-3 pt-2">
                <img src="/logo.png" alt="Broker Assistant Logo" className="h-12 w-auto object-contain mb-1" />
                <h2 className="text-2xl font-bold text-gray-950 tracking-tight">Login Broker Portal</h2>
                <p className="text-sm text-gray-600 leading-relaxed">
                  Sign in to manage your property database and dispatch bulk WhatsApp outreach.
                </p>
              </div>

              <div className="space-y-4 pt-1">
                <button
                  onClick={handleGoogleSignIn}
                  className="w-full bg-gray-950 hover:bg-black text-white font-semibold py-3.5 px-4 rounded-2xl text-sm flex items-center justify-center gap-3 transition shadow-lg hover:shadow-xl cursor-pointer group"
                >
                  <div className="w-6 h-6 bg-white rounded-full flex items-center justify-center p-1">
                    <svg className="w-4 h-4" viewBox="0 0 24 24">
                      <path
                        fill="#4285F4"
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                      />
                    </svg>
                  </div>
                  <span>Continue with Google</span>
                </button>

                <p className="text-[11px] text-gray-500 text-center leading-relaxed">
                  100% Private Workspace. Your contacts and WhatsApp logs are strictly isolated to your brokerage account.
                </p>
              </div>

            </div>
          </div>
        )}

        {/* Minimalist Footer */}
        <Footer />
      </main>
    );
  }

  // --- Render Authenticated Dashboard (Supports Light & Dark Themes) ---
  const isDark = theme === 'dark';

  return (
    <main
      className={`min-h-screen p-4 md:p-6 font-sans text-base transition-colors duration-200 relative ${isDark ? 'bg-[#181818] text-[#e1e1e1]' : 'bg-[#fafafd] text-gray-900 overflow-x-hidden'
        }`}
    >
      {/* Background blurs for Light theme matching public views */}
      {!isDark && (
        <>
          <div className="absolute -top-32 -left-32 w-[550px] h-[550px] bg-[#dbeafe]/60 rounded-full blur-[140px] pointer-events-none" />
          <div className="absolute top-1/4 right-0 w-[600px] h-[600px] bg-[#ffedd5]/70 rounded-full blur-[150px] pointer-events-none" />
          <div className="absolute bottom-0 left-1/3 w-[500px] h-[500px] bg-[#fce7f3]/60 rounded-full blur-[140px] pointer-events-none" />
        </>
      )}

      <div className="max-w-[1440px] mx-auto w-full space-y-5 relative z-10 px-2 sm:px-4">

        {/* Top Header with User Info, Theme Switch & Sign Out */}
        <header className="flex flex-col md:flex-row justify-between items-start md:items-center pb-1 gap-3">
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="Broker Assistant Logo" className="h-9 w-auto object-contain" />
            <div>
              <h1 className={`text-xl md:text-2xl font-semibold tracking-tight ${isDark ? 'text-white' : 'text-gray-950 font-pagani'}`}>
                Broker Assistant
              </h1>
              <p className={`text-[13px] ${isDark ? 'text-[#999999]' : 'text-gray-500'}`}>
                Search property owners, filter buildings, and deliver direct WhatsApp messages.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Workspace Switcher */}
            <nav
              className={`flex items-center p-1 rounded-xl border text-xs font-medium ${isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/90 border-gray-200 shadow-sm'
                }`}
            >
              <Link
                href="/"
                className="px-3 py-1.5 rounded-lg bg-[#89c900] text-gray-950 font-semibold shadow-sm"
              >
                Property Outreach
              </Link>
              <Link
                href="/referrals"
                className={`px-3 py-1.5 rounded-lg transition ${isDark ? 'text-[#aaaaaa] hover:text-white' : 'text-gray-600 hover:text-gray-950'
                  }`}
              >
                Mediator Referrals
              </Link>
            </nav>

            {/* Theme Toggle Button (Light / Dark) */}
            <button
              onClick={toggleTheme}
              type="button"
              title={`Switch to ${isDark ? 'Light' : 'Dark'} Mode`}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer shadow-sm ${isDark
                ? 'bg-[#222222] border-[#333333] text-gray-300 hover:text-white hover:border-[#444444]'
                : 'bg-white/90 border-gray-200 text-gray-700 hover:text-black hover:border-gray-300'
                }`}
            >
              {isDark ? (
                <>
                  <Sun className="w-4 h-4 text-amber-400" />
                  <span className="hidden sm:inline">Light Mode</span>
                </>
              ) : (
                <>
                  <Moon className="w-4 h-4 text-blue-600" />
                  <span className="hidden sm:inline">Dark Mode</span>
                </>
              )}
            </button>

            {/* User Account Pill */}
            <div
              className={`flex items-center gap-3 px-3 py-1.5 rounded-xl text-xs border shadow-sm ${isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/90 border-gray-200 backdrop-blur-md'
                }`}
            >
              <div className="flex flex-col text-right">
                <span className={`font-medium truncate max-w-[200px] sm:max-w-[220px] ${isDark ? 'text-white' : 'text-gray-950'}`}>
                  {session.user.email}
                </span>
                <span className={`text-[11px] flex items-center justify-end gap-1.5 mt-0.5 ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
                  Broker Account
                </span>
              </div>
              <button
                onClick={handleSignOut}
                title="Sign Out"
                className={`p-1.5 rounded-lg transition ml-1 cursor-pointer ${isDark
                  ? 'text-[#888888] hover:text-red-400 hover:bg-[#2b2b2b]'
                  : 'text-gray-400 hover:text-red-600 hover:bg-gray-100'
                  }`}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">

          {/* Left Column: WhatsApp Status, Import Listings & Message Template */}
          <div className="lg:col-span-1 space-y-5">

            {/* Combined Single Card: WhatsApp & Import */}
            <div
              className={`rounded-3xl p-5 sm:p-6 space-y-4 border transition-colors ${isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/95 backdrop-blur-md border-gray-200/90 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.07)]'
                }`}
            >

              {/* WhatsApp Section */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className={`text-lg font-semibold tracking-tight ${isDark ? 'text-white' : 'text-gray-950'}`}>
                    WhatsApp Connection
                  </h2>
                  {waStatus === 'connected' ? (
                    <span className="text-[10px] leading-none bg-[#89c900] text-gray-950 px-2 py-1 rounded-full font-bold flex items-center gap-1 shadow-sm">
                      <span className="w-1.5 h-1.5 rounded-full bg-gray-950 shrink-0" />
                      <span>Connected</span>
                    </span>
                  ) : waStatus === 'connecting' ? (
                    <span className="text-[10px] leading-none bg-amber-500/10 text-amber-500 border border-amber-500/30 px-2 py-0.5 rounded-full font-semibold flex items-center gap-1">
                      <RefreshCw className="w-3 h-3 animate-spin text-amber-500 shrink-0" />
                      <span>Scanning...</span>
                    </span>
                  ) : (
                    <span
                      className={`text-[10px] leading-none px-2 py-0.5 rounded-full font-semibold border ${isDark ? 'bg-[#2b2b2b] text-[#888888] border-[#383838]' : 'bg-gray-100 text-gray-500 border-gray-200'
                        }`}
                    >
                      Not Connected
                    </span>
                  )}
                </div>

                <p className={`text-[13px] leading-snug ${isDark ? 'text-[#999999]' : 'text-gray-600'}`}>
                  Link your phone to send messages directly to property owners from your WhatsApp account.
                </p>

                {/* QR Code Display when Connecting */}
                {waStatus === 'connecting' && waQrCode && (
                  <div
                    className={`rounded-xl p-2.5 flex flex-col items-center space-y-1.5 text-center border ${isDark ? 'bg-[#181818] border-[#3a3a3a]' : 'bg-gray-50 border-gray-200'
                      }`}
                  >
                    <div className="bg-white p-2 rounded-lg shadow-inner">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={waQrCode.startsWith('data:') ? waQrCode : `data:image/png;base64,${waQrCode}`}
                        alt="WhatsApp QR Code"
                        className="w-36 h-36 object-contain"
                      />
                    </div>
                    <p className={`text-xs ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
                      Scan with WhatsApp → Linked Devices
                    </p>
                  </div>
                )}

                {waError && (
                  <div className="p-2 bg-red-500/10 border border-red-500/30 rounded-lg text-xs text-red-500 flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-red-500 mt-0.5" />
                    <span>{waError}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleConnectWhatsApp}
                  disabled={waLoading}
                  className={`w-full font-medium py-2 px-3 rounded-lg text-[13px] flex items-center justify-center gap-1.5 transition cursor-pointer border ${isDark
                    ? 'bg-[#2a2a2a] hover:bg-[#333333] active:bg-[#3a3a3a] border-[#444444] text-white'
                    : 'bg-gray-900 hover:bg-black text-white border-transparent shadow-sm'
                    }`}
                >
                  {waLoading ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-400" />
                      <span>Connecting...</span>
                    </>
                  ) : waStatus === 'connected' ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 text-white" />
                      <span>WhatsApp Linked (Refresh)</span>
                    </>
                  ) : waStatus === 'connecting' ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 text-blue-400" />
                      <span>Refresh QR Code</span>
                    </>
                  ) : (
                    <>
                      <Smartphone className="w-3.5 h-3.5 text-white" />
                      <span>Link WhatsApp Account</span>
                    </>
                  )}
                </button>
              </div>

              <div className={`border-t ${isDark ? 'border-[#333333]' : 'border-gray-200'}`} />

              {/* Import CSV Section */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className={`text-lg font-semibold tracking-tight ${isDark ? 'text-white' : 'text-gray-950'}`}>
                    Import Property Listings
                  </h2>
                  <span
                    className={`text-[11px] px-1.5 py-0.5 rounded font-mono ${isDark ? 'bg-[#2b2b2b] text-[#888888]' : 'bg-gray-100 text-gray-500'
                      }`}
                  >
                    CSV
                  </span>
                </div>
                <p className={`text-[13px] leading-snug ${isDark ? 'text-[#999999]' : 'text-gray-600'}`}>
                  Upload your CSV spreadsheet to add or update your property and owner listings.
                </p>
                <input
                  type="file"
                  accept=".csv"
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className={`w-full font-medium py-2 px-3 rounded-lg text-[13px] flex items-center justify-center gap-1.5 transition shadow-sm cursor-pointer border ${isDark
                    ? 'bg-[#2a2a2a] hover:bg-[#333333] active:bg-[#3a3a3a] border-[#444444] text-white'
                    : 'bg-white hover:bg-gray-50 text-gray-900 border-gray-300'
                    }`}
                >
                  {uploading ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-400" />
                      <span>{uploadProgress || 'Importing...'}</span>
                    </>
                  ) : (
                    <>
                      <FileText className={`w-3.5 h-3.5 ${isDark ? 'text-white' : 'text-gray-700'}`} />
                      <span>Upload CSV File</span>
                    </>
                  )}
                </button>

                {importResult && (
                  <div
                    className={`p-2 rounded-lg text-xs flex items-start gap-1.5 ${importResult.success
                      ? isDark
                        ? 'bg-[#1b2a1e] border border-[#2e5235] text-[#7ce090]'
                        : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                      : isDark
                        ? 'bg-[#2d1b1b] border border-[#542828] text-[#f87171]'
                        : 'bg-red-50 border border-red-200 text-red-800'
                      }`}
                  >
                    {importResult.success ? (
                      <>
                        <CheckCircle className="w-3.5 h-3.5 flex-shrink-0 text-emerald-600 mt-0.5" />
                        <div>
                          <p className="font-medium text-emerald-700">Properties Imported!</p>
                          <p className="text-xs text-emerald-600">
                            {importResult.total_processed} record(s) added to portfolio.
                          </p>
                        </div>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-red-500 mt-0.5" />
                        <div>
                          <p className="font-medium text-red-700">Import Failed</p>
                          <p className="text-xs text-red-600">{importResult.error}</p>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

            </div>

            {/* Template Editor Card */}
            <div
              className={`rounded-3xl p-5 sm:p-6 space-y-3 border transition-colors ${isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/95 backdrop-blur-md border-gray-200/90 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.07)]'
                }`}
            >
              <h2 className={`text-lg font-semibold tracking-tight ${isDark ? 'text-white' : 'text-gray-950'}`}>
                Message Template
              </h2>
              <p className={`text-[13px] ${isDark ? 'text-[#999999]' : 'text-gray-600'}`}>
                Click tags to insert details automatically:
              </p>
              {/* Message Template Tags */}
              <div className="flex flex-wrap gap-1.5">
                {[
                  { tag: 'owner_name', label: '+ Owner Name' },
                  { tag: 'area', label: '+ Area/Zone' },
                  { tag: 'building_name', label: '+ Building' },
                  { tag: 'unit_number', label: '+ Unit' },
                  { tag: 'rooms', label: '+ Rooms' }
                ].map(item => (
                  <button
                    key={item.tag}
                    type="button"
                    onClick={() => insertTag(item.tag)}
                    className={`text-xs px-2.5 py-1 rounded-lg border transition cursor-pointer font-medium ${isDark
                      ? 'bg-[#89c900]/15 hover:bg-[#89c900]/25 text-[#d8e454] border-[#89c900]/40'
                      : 'bg-[#89c900]/15 hover:bg-[#89c900]/25 text-gray-900 border-[#89c900]/40'
                      }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <textarea
                rows={4}
                value={template}
                onChange={e => setTemplate(e.target.value)}
                className={`w-full rounded-xl p-3 text-[13px] border focus:outline-none focus:border-[#89c900] leading-relaxed resize-y ${isDark
                  ? 'bg-[#181818] border-[#3a3a3a] text-white'
                  : 'bg-gray-50 border-gray-200 text-gray-900'
                  }`}
              />

              {/* Send Button */}
              <button
                type="button"
                onClick={handleDispatch}
                disabled={sending || selectedIds.size === 0}
                className={`w-full font-bold py-3 px-4 rounded-xl text-sm flex items-center justify-center gap-2 transition ${sending || selectedIds.size === 0
                  ? isDark
                    ? 'bg-[#2a2a2a] text-[#666666] border border-[#383838] cursor-not-allowed shadow-none'
                    : 'bg-gray-200 text-gray-500 border border-gray-300/80 cursor-not-allowed shadow-none'
                  : 'bg-[#89c900] hover:bg-[#7bb700] active:bg-[#6fa500] text-gray-950 shadow-md cursor-pointer'
                  }`}
              >
                {sending ? (
                  <RefreshCw className={`w-4 h-4 animate-spin ${selectedIds.size === 0 ? (isDark ? 'text-[#666666]' : 'text-gray-500') : 'text-gray-950'}`} />
                ) : (
                  <Send className={`w-4 h-4 ${selectedIds.size === 0 ? (isDark ? 'text-[#666666]' : 'text-gray-500') : 'text-gray-950'}`} />
                )}
                <span>
                  {sending
                    ? 'Sending Messages...'
                    : `Send WhatsApp Messages (${selectedIds.size.toLocaleString()} selected)`}
                </span>
              </button>

              {dispatchResult && (
                <div
                  className={`p-3 rounded-xl text-xs border ${dispatchResult.success
                    ? isDark
                      ? 'bg-[#1b2a1e] border-[#2e5235] text-[#7ce090]'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : isDark
                      ? 'bg-[#2d1b1b] border-[#542828] text-[#f87171]'
                      : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                >
                  {dispatchResult.success ? (
                    <div className="space-y-1">
                      <p className="font-semibold flex items-center gap-1.5 text-emerald-600">
                        <CheckCircle className="w-4 h-4" /> Messages successfully sent!
                      </p>
                      <p>Total: {dispatchResult.total_sent} messages queued for delivery.</p>
                      <p className="italic truncate opacity-80">Sample: &quot;{dispatchResult.sample_message}&quot;</p>
                    </div>
                  ) : (
                    <p>Error sending messages: {dispatchResult.error}</p>
                  )}
                </div>
              )}
            </div>

          </div>

          {/* Right Column: Search Bar & Results Table */}
          <div className="lg:col-span-2 space-y-5">

            {/* Inline Search Bar */}
            <form
              onSubmit={handleSearch}
              className={`rounded-3xl p-4 sm:p-5 flex flex-col gap-3.5 border transition-colors relative z-30 ${isDark
                ? 'bg-[#222222] border-[#333333]'
                : 'bg-white/95 backdrop-blur-md border-gray-200/90 shadow-[0_20px_40px_-15px_rgba(0,0,0,0.06)]'
                }`}
            >
              {/* Row 1: Keyword Input + Search & Clear Action Buttons */}
              <div className="flex items-center gap-2.5 w-full">
                <div className="relative flex-1 min-w-0">
                  <input
                    type="text"
                    placeholder="Search by building, owner, phone or unit number..."
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    className={`w-full rounded-xl px-4 py-2.5 text-sm border focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 ${isDark
                      ? 'bg-[#181818] border-[#3a3a3a] text-white placeholder-[#666666]'
                      : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
                      }`}
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      className={`absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer ${isDark ? 'text-[#888888] hover:text-white' : 'text-gray-400 hover:text-gray-700'
                        }`}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {/* Search Button */}
                <button
                  type="submit"
                  disabled={loading}
                  title="Search Properties"
                  className="bg-[#89c900] hover:bg-[#7bb700] active:bg-[#6fa500] disabled:opacity-50 text-gray-950 font-bold px-4 sm:px-5 h-[42px] rounded-xl flex items-center justify-center gap-2 transition shadow-sm flex-shrink-0 cursor-pointer"
                >
                  {loading ? (
                    <RefreshCw className="w-4 h-4 animate-spin text-gray-950" />
                  ) : (
                    <Search className="w-4 h-4 text-gray-950" />
                  )}
                  <span className="hidden sm:inline text-sm">Search</span>
                </button>

                {/* Clear button if search is active */}
                {(searchTerm || selectedArea || selectedBuilding || selectedRooms.length > 0) && (
                  <button
                    type="button"
                    onClick={handleClearFilters}
                    title="Clear all filters"
                    className={`h-[42px] px-3.5 rounded-xl border transition flex items-center justify-center flex-shrink-0 cursor-pointer shadow-sm ${isDark
                      ? 'bg-[#181818] border-[#3a3a3a] text-[#aaaaaa] hover:text-white hover:bg-[#252525] hover:border-[#555555]'
                      : 'bg-white border-gray-200 text-gray-500 hover:text-gray-900 hover:bg-gray-50 hover:border-gray-300'
                      }`}
                  >
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>

              {/* Row 2: Categorical Filter Dropdowns (Area, Building, Rooms) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 w-full">
                {/* Custom Styled Area / Zone Select Dropdown */}
                <div ref={areaDropdownRef} className="relative w-full">
                  <button
                    type="button"
                    onClick={() => {
                      setIsAreaOpen(!isAreaOpen);
                      setIsBuildingOpen(false);
                      setIsRoomsOpen(false);
                    }}
                    className={`w-full rounded-xl px-3.5 py-2.5 text-sm flex justify-between items-center border transition focus:outline-none focus:border-blue-500 cursor-pointer ${isDark
                      ? 'bg-[#181818] border-[#3a3a3a] text-white hover:border-[#555555]'
                      : 'bg-gray-50 border-gray-200 text-gray-900 hover:border-gray-300'
                      }`}
                  >
                    <span className="truncate pr-2">
                      {areasLoading
                        ? 'Loading areas...'
                        : selectedArea || `All Areas (${areas.length.toLocaleString()})`}
                    </span>
                    <ChevronDown className={`w-4 h-4 flex-shrink-0 transition-transform duration-200 ${isAreaOpen ? 'rotate-180' : ''} ${isDark ? 'text-[#888888]' : 'text-gray-500'}`} />
                  </button>

                  {isAreaOpen && (
                    <div
                      className={`absolute top-full left-0 mt-1.5 w-full rounded-xl border shadow-2xl z-50 overflow-hidden ${isDark ? 'bg-[#1e1e1e] border-[#3a3a3a]' : 'bg-white border-gray-200'
                        }`}
                    >
                      {areas.length > 5 && (
                        <div className={`p-2 border-b ${isDark ? 'border-[#2d2d2d] bg-[#181818]' : 'border-gray-100 bg-gray-50'}`}>
                          <input
                            type="text"
                            placeholder="Filter areas..."
                            value={areaSearch}
                            onChange={e => setAreaSearch(e.target.value)}
                            className={`w-full px-2.5 py-1.5 text-xs rounded-lg border focus:outline-none ${isDark
                              ? 'bg-[#222222] border-[#333333] text-white placeholder-[#777777] focus:border-blue-500'
                              : 'bg-white border-gray-200 text-gray-900 placeholder-gray-400 focus:border-blue-500'
                              }`}
                          />
                        </div>
                      )}

                      <div className="max-h-60 overflow-y-auto py-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedArea('');
                            setSelectedBuilding('');
                            setIsAreaOpen(false);
                            setAreaSearch('');
                          }}
                          className={`w-full text-left px-3.5 py-2 text-sm flex items-center justify-between transition cursor-pointer ${!selectedArea
                            ? isDark
                              ? 'bg-blue-600/20 text-blue-400 font-semibold'
                              : 'bg-blue-50 text-blue-600 font-semibold'
                            : isDark
                              ? 'hover:bg-[#2a2a2a] text-white'
                              : 'hover:bg-gray-50 text-gray-800'
                            }`}
                        >
                          <span>All Areas ({areas.length.toLocaleString()})</span>
                          {!selectedArea && <Check className="w-3.5 h-3.5 text-blue-500" />}
                        </button>

                        {areas
                          .filter(a => a.toLowerCase().includes(areaSearch.toLowerCase()))
                          .map(a => (
                            <button
                              key={a}
                              type="button"
                              onClick={() => {
                                setSelectedArea(a);
                                setSelectedBuilding('');
                                setIsAreaOpen(false);
                                setAreaSearch('');
                              }}
                              className={`w-full text-left px-3.5 py-2 text-sm flex items-center justify-between transition cursor-pointer ${selectedArea === a
                                ? isDark
                                  ? 'bg-blue-600/20 text-blue-400 font-semibold'
                                : 'bg-blue-50 text-blue-600 font-semibold'
                                : isDark
                                  ? 'hover:bg-[#2a2a2a] text-[#cccccc] hover:text-white'
                                  : 'hover:bg-gray-50 text-gray-800'
                                }`}
                            >
                              <span className="truncate pr-2">{a}</span>
                              {selectedArea === a && <Check className="w-3.5 h-3.5 text-blue-500 flex-shrink-0" />}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Custom Styled Building Select Dropdown */}
                <div ref={buildingDropdownRef} className="relative w-full">
                  <button
                    type="button"
                    onClick={() => {
                      setIsBuildingOpen(!isBuildingOpen);
                      setIsAreaOpen(false);
                      setIsRoomsOpen(false);
                    }}
                    className={`w-full rounded-xl px-3.5 py-2.5 text-sm flex justify-between items-center border transition focus:outline-none focus:border-blue-500 cursor-pointer ${isDark
                      ? 'bg-[#181818] border-[#3a3a3a] text-white hover:border-[#555555]'
                      : 'bg-gray-50 border-gray-200 text-gray-900 hover:border-gray-300'
                      }`}
                  >
                    <span className="truncate pr-2">
                      {buildingsLoading
                        ? 'Loading buildings...'
                        : selectedBuilding || `All Buildings (${buildings.length.toLocaleString()})`}
                    </span>
                    <ChevronDown className={`w-4 h-4 flex-shrink-0 transition-transform duration-200 ${isBuildingOpen ? 'rotate-180' : ''} ${isDark ? 'text-[#888888]' : 'text-gray-500'}`} />
                  </button>

                  {isBuildingOpen && (
                    <div
                      className={`absolute top-full left-0 mt-1.5 w-full rounded-xl border shadow-2xl z-50 overflow-hidden ${isDark ? 'bg-[#1e1e1e] border-[#3a3a3a]' : 'bg-white border-gray-200'
                        }`}
                    >
                      {/* Optional Quick Filter input if list is long */}
                      {buildings.length > 6 && (
                        <div className={`p-2 border-b ${isDark ? 'border-[#2d2d2d] bg-[#181818]' : 'border-gray-100 bg-gray-50'}`}>
                          <input
                            type="text"
                            placeholder="Filter buildings..."
                            value={buildingSearch}
                            onChange={e => setBuildingSearch(e.target.value)}
                            className={`w-full px-2.5 py-1.5 text-xs rounded-lg border focus:outline-none ${isDark
                              ? 'bg-[#222222] border-[#333333] text-white placeholder-[#777777] focus:border-blue-500'
                              : 'bg-white border-gray-200 text-gray-900 placeholder-gray-400 focus:border-blue-500'
                              }`}
                          />
                        </div>
                      )}

                      <div className="max-h-60 overflow-y-auto py-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBuilding('');
                            setIsBuildingOpen(false);
                            setBuildingSearch('');
                          }}
                          className={`w-full text-left px-3.5 py-2 text-sm flex items-center justify-between transition cursor-pointer ${!selectedBuilding
                            ? isDark
                              ? 'bg-blue-600/20 text-blue-400 font-semibold'
                              : 'bg-blue-50 text-blue-600 font-semibold'
                            : isDark
                              ? 'hover:bg-[#2a2a2a] text-white'
                              : 'hover:bg-gray-50 text-gray-800'
                            }`}
                        >
                          <span>All Buildings ({buildings.length.toLocaleString()})</span>
                          {!selectedBuilding && <Check className="w-3.5 h-3.5 text-blue-500" />}
                        </button>

                        {buildings
                          .filter(b => b.toLowerCase().includes(buildingSearch.toLowerCase()))
                          .map(b => (
                            <button
                              key={b}
                              type="button"
                              onClick={() => {
                                setSelectedBuilding(b);
                                setIsBuildingOpen(false);
                                setBuildingSearch('');
                              }}
                              className={`w-full text-left px-3.5 py-2 text-sm flex items-center justify-between transition cursor-pointer ${selectedBuilding === b
                                ? isDark
                                  ? 'bg-blue-600/20 text-blue-400 font-semibold'
                                  : 'bg-blue-50 text-blue-600 font-semibold'
                                : isDark
                                  ? 'hover:bg-[#2a2a2a] text-[#cccccc] hover:text-white'
                                  : 'hover:bg-gray-50 text-gray-800'
                                }`}
                            >
                              <span className="truncate pr-2">{b}</span>
                              {selectedBuilding === b && <Check className="w-3.5 h-3.5 text-blue-500 flex-shrink-0" />}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Rooms Multi-Select Dropdown */}
                <div ref={roomsDropdownRef} className="relative w-full">
                  <button
                    type="button"
                    onClick={() => {
                      setIsRoomsOpen(!isRoomsOpen);
                      setIsAreaOpen(false);
                      setIsBuildingOpen(false);
                    }}
                    className={`w-full rounded-xl px-3.5 py-2.5 text-sm flex justify-between items-center border transition focus:outline-none focus:border-blue-500 cursor-pointer ${isDark
                      ? 'bg-[#181818] border-[#3a3a3a] text-white hover:border-[#555555]'
                      : 'bg-gray-50 border-gray-200 text-gray-900 hover:border-gray-300'
                      }`}
                  >
                    <span className="truncate pr-2">
                      {roomsLoading
                        ? 'Loading rooms...'
                        : selectedRooms.length === 0
                          ? 'All Rooms'
                          : selectedRooms.length === 1
                            ? formatRoomLabel(selectedRooms[0])
                            : `${selectedRooms.length} Rooms Selected`}
                    </span>
                    <ChevronDown className={`w-4 h-4 flex-shrink-0 transition-transform duration-200 ${isRoomsOpen ? 'rotate-180' : ''} ${isDark ? 'text-[#888888]' : 'text-gray-500'}`} />
                  </button>

                  {isRoomsOpen && (
                    <div
                      className={`absolute top-full left-0 mt-1.5 w-full rounded-xl border shadow-2xl z-50 max-h-60 overflow-y-auto py-1 ${isDark ? 'bg-[#1e1e1e] border-[#3a3a3a]' : 'bg-white border-gray-200'
                        }`}
                    >
                      {roomsLoading ? (
                        <div className={`px-3 py-3 text-sm text-center ${isDark ? 'text-[#888888]' : 'text-gray-400'}`}>
                          Loading rooms...
                        </div>
                      ) : roomsOptions.length === 0 ? (
                        <div className={`px-3 py-3 text-sm text-center ${isDark ? 'text-[#888888]' : 'text-gray-400'}`}>
                          No rooms found
                        </div>
                      ) : (
                        roomsOptions.map(room => (
                          <label
                            key={room}
                            className={`flex items-center gap-2.5 px-3.5 py-2 cursor-pointer text-sm transition ${isDark ? 'hover:bg-[#2a2a2a] text-white' : 'hover:bg-gray-50 text-gray-900'
                              }`}
                          >
                            <input
                              type="checkbox"
                              checked={selectedRooms.includes(room)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedRooms([...selectedRooms, room]);
                                } else {
                                  setSelectedRooms(selectedRooms.filter(r => r !== room));
                                }
                              }}
                              className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                            />
                            <span className="truncate">{formatRoomLabel(room)}</span>
                          </label>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            </form>

            {/* Results & Checkbox Table Card */}
            <div
              className={`rounded-3xl p-5 sm:p-6 flex flex-col min-h-[520px] space-y-4 border transition-colors ${isDark ? 'bg-[#222222] border-[#333333]' : 'bg-white/95 backdrop-blur-md border-gray-200/90 shadow-[0_25px_50px_-12px_rgba(0,0,0,0.07)]'
                }`}
            >
              <div
                className={`flex flex-col sm:flex-row justify-between items-start sm:items-center border-b pb-4 gap-2 ${isDark ? 'border-[#2d2d2d]' : 'border-gray-200'
                  }`}
              >
                <div className="flex items-center gap-3">
                  <h2 className={`text-lg font-semibold flex items-center gap-2 ${isDark ? 'text-white' : 'text-gray-950'}`}>
                    <span>Properties Found</span>
                    <span
                      className={`text-xs border px-2.5 py-0.5 rounded-full font-medium ${isDark
                        ? 'bg-[#89c900]/15 text-[#d8e454] border-[#89c900]/40'
                        : 'bg-[#89c900]/15 text-gray-900 border-[#89c900]/40'
                        }`}
                    >
                      {results.length.toLocaleString()}
                    </span>
                  </h2>
                  {results.length > 0 && (
                    <span
                      className={`text-xs px-2.5 py-0.5 rounded-full font-medium shadow-sm ${isDark ? 'bg-white text-gray-950' : 'bg-gray-950 text-white'
                        }`}
                    >
                      {selectedIds.size} of {results.length} selected
                    </span>
                  )}
                </div>

                {results.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      className={`text-xs px-3 py-1.5 rounded-lg border transition cursor-pointer font-medium ${isDark
                        ? 'bg-[#2d2d2d] hover:bg-[#383838] border-[#444444] text-[#cccccc] hover:text-white'
                        : 'bg-gray-100 hover:bg-gray-200 border-gray-300 text-gray-800'
                        }`}
                    >
                      {isAllSelected ? 'Deselect All' : 'Select All'}
                    </button>
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className={`text-xs transition ml-2 cursor-pointer font-medium ${isDark ? 'text-[#888888] hover:text-white' : 'text-gray-500 hover:text-gray-900'
                        }`}
                    >
                      Clear results
                    </button>
                  </div>
                )}
              </div>

              {loading ? (
                <div className={`flex-1 flex flex-col items-center justify-center py-20 space-y-3 ${isDark ? 'text-[#888888]' : 'text-gray-400'}`}>
                  <RefreshCw className="w-8 h-8 animate-spin text-blue-500" />
                  <p className="text-sm">Loading properties...</p>
                </div>
              ) : results.length === 0 ? (
                <div className={`flex-1 flex flex-col items-center justify-center py-20 space-y-3 ${isDark ? 'text-[#777777]' : 'text-gray-400'}`}>
                  <Search className={`w-12 h-12 stroke-[1.5] ${isDark ? 'text-[#444444]' : 'text-gray-300'}`} />
                  <p className={`text-base font-medium ${isDark ? 'text-[#aaaaaa]' : 'text-gray-700'}`}>
                    {hasSearched
                      ? 'No properties found matching your search.'
                      : 'Search by keyword (e.g. building name, property type/Studio, owner, phone) or select a building above.'}
                  </p>
                  <p className={`text-xs max-w-sm text-center ${isDark ? 'text-[#666666]' : 'text-gray-500'}`}>
                    Tip: Select properties using the checkboxes to send them a personalized message.
                  </p>
                </div>
              ) : (
                <div
                  className={`overflow-x-auto flex-1 max-h-[650px] overflow-y-auto rounded-xl border ${isDark ? 'border-[#2d2d2d]' : 'border-gray-200'
                    }`}
                >
                  <table className="w-full text-left border-collapse text-sm">
                    <thead
                      className={`sticky top-0 z-10 shadow-sm border-b font-medium ${isDark ? 'bg-[#1a1a1a] text-[#aaaaaa] border-[#2d2d2d]' : 'bg-gray-50 text-gray-600 border-gray-200'
                        }`}
                    >
                      <tr>
                        <th className="py-3 px-3 w-10 text-center">
                          <input
                            type="checkbox"
                            checked={isAllSelected}
                            ref={input => {
                              if (input) input.indeterminate = isPartiallySelected;
                            }}
                            onChange={toggleSelectAll}
                            className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-0 cursor-pointer"
                          />
                        </th>
                        <th className="py-3 px-4">Owner Name</th>
                        <th className="py-3 px-4">Phone Number</th>
                        <th className="py-3 px-4">Area / Zone</th>
                        <th className="py-3 px-4">Building</th>
                        <th className="py-3 px-4">Unit</th>
                        <th className="py-3 px-4">Rooms</th>
                        <th className="py-3 px-4">Message Preview</th>
                      </tr>
                    </thead>
                    <tbody
                      className={`divide-y ${isDark ? 'divide-[#2a2a2a] bg-[#1f1f1f]' : 'divide-gray-100 bg-white'
                        }`}
                    >
                      {results.map((row: any) => {
                        const isSelected = selectedIds.has(row.id);
                        const msg = template
                          .replace(/{owner_name}/gi, row.owner_name || '')
                          .replace(/{building_name}/gi, row.building_name || '')
                          .replace(/{unit_number}/gi, row.unit_number || '')
                          .replace(/{rooms}/gi, row.rooms || '')
                          .replace(/{area}/gi, row.area_en || '')
                          .replace(/[ \t]+/g, ' ')
                          .trim();

                        return (
                          <tr
                            key={row.id}
                            onClick={() => toggleSelectRow(row.id)}
                            className={`transition cursor-pointer group ${isSelected
                              ? isDark
                                ? 'bg-[#1e293b]/50 hover:bg-[#1e293b]/70'
                                : 'bg-blue-50/80 hover:bg-blue-100/80'
                              : isDark
                                ? 'hover:bg-[#282828]'
                                : 'hover:bg-gray-50/80'
                              }`}
                          >
                            <td className="py-3 px-3 text-center" onClick={e => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelectRow(row.id)}
                                className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-0 cursor-pointer"
                              />
                            </td>
                            <td
                              className={`py-3 px-4 font-medium whitespace-nowrap ${isDark ? 'text-white' : 'text-gray-950'
                                }`}
                            >
                              {row.owner_name || <span className="opacity-40 italic">Unknown</span>}
                            </td>
                            <td className="py-3 px-4 font-mono text-blue-600 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span>{row.phone}</span>
                                <button
                                  type="button"
                                  onClick={e => {
                                    e.stopPropagation();
                                    copyToClipboard(row.phone);
                                  }}
                                  title="Copy phone number"
                                  className={`opacity-0 group-hover:opacity-100 transition p-1 cursor-pointer ${isDark ? 'text-[#888888] hover:text-white' : 'text-gray-400 hover:text-gray-800'
                                    }`}
                                >
                                  {copiedPhone === row.phone ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </td>
                            <td className={`py-3 px-4 whitespace-nowrap ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                              {row.area_en ? (
                                <span
                                  className={`px-2 py-0.5 rounded text-xs border ${isDark
                                    ? 'bg-[#89c900]/10 text-[#d8e454] border-[#89c900]/30'
                                    : 'bg-[#89c900]/15 text-[#557e00] border-[#89c900]/30 font-medium'
                                    }`}
                                >
                                  {row.area_en}
                                </span>
                              ) : (
                                <span className="opacity-40">-</span>
                              )}
                            </td>
                            <td className={`py-3 px-4 whitespace-nowrap ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                              {row.building_name || '-'}
                            </td>
                            <td className={`py-3 px-4 whitespace-nowrap ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                              <span
                                className={`px-2 py-0.5 rounded text-xs border ${isDark ? 'bg-[#2a2a2a] border-transparent' : 'bg-gray-100 border-gray-200'
                                  }`}
                              >
                                {row.unit_number || '-'}
                              </span>
                            </td>
                            <td className={`py-3 px-4 whitespace-nowrap ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
                              {row.rooms || '-'}
                            </td>
                            <td className={`py-3 px-4 max-w-xs truncate ${isDark ? 'text-[#aaaaaa]' : 'text-gray-600'}`} title={msg}>
                              <span
                                className={`text-xs px-2.5 py-1 rounded-lg block truncate border ${isDark
                                  ? 'bg-[#181818] border-[#2e2e2e]'
                                  : 'bg-gray-50 border-gray-200 text-gray-700'
                                  }`}
                              >
                                {msg}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

          </div>
        </div>
      </div>

      {detectedSchema && (
        <AiImportModal
          isOpen={aiModalOpen}
          fileName={csvFileName}
          allCleanLines={csvCleanLines}
          initialSchema={detectedSchema}
          provider={aiProvider}
          isDark={isDark}
          onClose={() => {
            setAiModalOpen(false);
            setCsvCleanLines([]);
          }}
          onImportSuccess={handleAiImportSuccess}
        />
      )}
    </main>
  );
}
