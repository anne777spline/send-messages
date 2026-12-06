'use client';

import React, { useState, useEffect } from 'react';
import { X, RefreshCw, AlertCircle } from 'lucide-react';
import CustomSelect from '@/components/ui/CustomSelect';

export interface MediatorItem {
  id: string;
  name: string;
  phone_number: string;
  building_label: string | null;
  notes: string | null;
  qr_token: string;
  qr_url: string;
  portal_token?: string | null;
  portal_url?: string | null;
  portal_activated?: boolean;
  portal_activated_at?: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  created_at: string;
  total_scans: number;
  inactive_scans: number;
  confirmed_referrals: number;
  paid_commissions: number;
  conversion_rate: number;
  last_referral_at: string | null;
}

interface MediatorFormModalProps {
  isOpen: boolean;
  mediator: MediatorItem | null;
  isDark: boolean;
  onClose: () => void;
  onSaved: (mediator: MediatorItem, isNew: boolean) => void;
}

export default function MediatorFormModal({
  isOpen,
  mediator,
  isDark,
  onClose,
  onSaved,
}: MediatorFormModalProps) {
  const isEditing = Boolean(mediator);
  const [name, setName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [buildingLabel, setBuildingLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (mediator) {
      setName(mediator.name);
      setPhoneNumber(mediator.phone_number);
      setBuildingLabel(mediator.building_label || '');
      setNotes(mediator.notes || '');
      setStatus(mediator.status);
    } else {
      setName('');
      setPhoneNumber('');
      setBuildingLabel('');
      setNotes('');
      setStatus('ACTIVE');
    }
    setError(null);
  }, [isOpen, mediator]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const endpoint = isEditing ? `/api/mediators/${mediator!.id}` : '/api/mediators';
      const method = isEditing ? 'PATCH' : 'POST';
      const payload: Record<string, unknown> = {
        name: name.trim(),
        phone_number: phoneNumber.trim(),
        building_label: buildingLabel.trim() || null,
        notes: notes.trim() || null,
      };
      if (isEditing) payload.status = status;

      const res = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save mediator');
      }

      onSaved(data.mediator, !isEditing);
    } catch (err: any) {
      setError(err.message || 'Error saving mediator');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = isDark
    ? 'bg-[#181818] border-white/[0.10] text-white placeholder-[#8a8a8a] hover:border-white/[0.18]'
    : 'bg-white border-slate-900/[0.10] text-slate-900 placeholder-slate-400 hover:border-slate-900/[0.18] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-md p-4">
      <div
        className={`w-full max-w-md rounded-2xl p-6 border space-y-6 ${
          isDark
            ? 'bg-[#222222] border-white/[0.10] text-[#e5e5e5] shadow-[0_24px_64px_rgba(0,0,0,0.55)]'
            : 'bg-white border-slate-900/[0.08] text-slate-900 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.18)]'
        }`}
      >
        <div
          className={`flex items-start justify-between pb-4 border-b ${
            isDark ? 'border-white/[0.06]' : 'border-slate-900/[0.06]'
          }`}
        >
          <div>
            <h2
              className={`text-lg font-semibold tracking-[-0.015em] ${
                isDark ? 'text-white' : 'text-slate-950'
              }`}
            >
              {isEditing ? 'Edit Mediator' : 'Register Mediator'}
            </h2>
            <p className={`text-xs mt-1 ${isDark ? 'text-[#a3a3a3]' : 'text-slate-600'}`}>
              {isEditing
                ? 'Updating details preserves the permanent QR code.'
                : 'A permanent QR code will be generated automatically.'}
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

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
              Full Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              minLength={2}
              placeholder="e.g. Tariq Mahmood"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
            />
          </div>

          <div className="space-y-1.5">
            <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
              Phone Number <span className="text-red-500">*</span>
            </label>
            <input
              type="tel"
              required
              placeholder="e.g. +971501234567 or 0501234567"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              className={`w-full h-10 rounded-[10px] px-3.5 text-sm font-mono border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
            />
          </div>

          <div className="space-y-1.5">
            <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
              Building / Tower (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Binghatti Emerald"
              value={buildingLabel}
              onChange={(e) => setBuildingLabel(e.target.value)}
              className={`w-full h-10 rounded-[10px] px-3.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 transition ${inputCls}`}
            />
          </div>

          {isEditing && (
            <div className="space-y-1.5">
              <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
                Status
              </label>
              <CustomSelect
                value={status}
                onChange={(v) => setStatus(v as 'ACTIVE' | 'INACTIVE')}
                isDark={isDark}
                options={[
                  { value: 'ACTIVE', label: 'Active (Attributes Referrals)' },
                  { value: 'INACTIVE', label: 'Inactive (Redirects Only)' },
                ]}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label className={`block text-xs font-medium tracking-[0.01em] ${isDark ? 'text-[#d4d4d4]' : 'text-slate-700'}`}>
              Notes (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="Shift hours, commission agreement, or tower gate..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={`w-full rounded-[10px] px-3.5 py-2.5 text-sm border focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/35 focus-visible:border-blue-500 resize-none transition ${inputCls}`}
            />
          </div>

          {error && (
            <div
              className={`p-3.5 rounded-xl text-sm border flex items-start gap-2 ${
                isDark
                  ? 'bg-red-500/10 border-red-500/30 text-red-300'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className={`h-10 px-4 rounded-[10px] text-sm font-medium border transition cursor-pointer ${
                isDark
                  ? 'bg-[#2a2a2a] hover:bg-[#333333] border-white/[0.10] text-[#e5e5e5]'
                  : 'bg-white hover:bg-slate-50 border-slate-900/[0.12] text-slate-700'
              }`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-10 bg-[#89c900] hover:bg-[#7bb700] active:scale-[0.99] disabled:opacity-50 text-[#0a0a0a] font-semibold px-5 rounded-[10px] text-sm flex items-center gap-2 transition cursor-pointer"
            >
              {saving && <RefreshCw className="w-4 h-4 animate-spin" />}
              <span>{isEditing ? 'Save Changes' : 'Create & Generate QR'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
