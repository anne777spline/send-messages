'use client';

import React, { useState, useEffect } from 'react';
import { X, RefreshCw, AlertCircle } from 'lucide-react';

export interface MediatorItem {
  id: string;
  name: string;
  phone_number: string;
  building_label: string | null;
  notes: string | null;
  qr_token: string;
  qr_url: string;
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        className={`w-full max-w-md rounded-3xl p-6 border shadow-2xl space-y-5 ${
          isDark
            ? 'bg-[#222222] border-[#333333] text-[#e1e1e1]'
            : 'bg-white border-gray-200 text-gray-900'
        }`}
      >
        <div
          className={`flex items-center justify-between pb-3 border-b ${
            isDark ? 'border-[#2e2e2e]' : 'border-gray-100'
          }`}
        >
          <div>
            <h2 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-950'}`}>
              {isEditing ? 'Edit Mediator' : 'Register Mediator'}
            </h2>
            <p className={`text-xs mt-0.5 ${isDark ? 'text-[#888888]' : 'text-gray-500'}`}>
              {isEditing
                ? 'Updating details preserves the mediator permanent QR code.'
                : 'A permanent QR code will be generated automatically.'}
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

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
              Full Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              minLength={2}
              placeholder="e.g. Tariq Mahmood"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`w-full rounded-xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-blue-500 ${
                isDark
                  ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
              }`}
            />
          </div>

          <div className="space-y-1.5">
            <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
              Phone Number <span className="text-red-500">*</span>
            </label>
            <input
              type="tel"
              required
              placeholder="e.g. +971501234567 or 0501234567"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              className={`w-full rounded-xl px-3.5 py-2.5 text-sm font-mono border focus:outline-none focus:border-blue-500 ${
                isDark
                  ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
              }`}
            />
          </div>

          <div className="space-y-1.5">
            <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
              Building / Tower (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Binghatti Emerald"
              value={buildingLabel}
              onChange={(e) => setBuildingLabel(e.target.value)}
              className={`w-full rounded-xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-blue-500 ${
                isDark
                  ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
              }`}
            />
          </div>

          {isEditing && (
            <div className="space-y-1.5">
              <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as 'ACTIVE' | 'INACTIVE')}
                className={`w-full rounded-xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-blue-500 ${
                  isDark
                    ? 'bg-[#181818] border-[#333333] text-white'
                    : 'bg-gray-50 border-gray-200 text-gray-900'
                }`}
              >
                <option value="ACTIVE">Active (Attributes Referrals)</option>
                <option value="INACTIVE">Inactive (Redirects Only, No Attribution)</option>
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <label className={`block text-xs font-medium ${isDark ? 'text-[#cccccc]' : 'text-gray-700'}`}>
              Notes (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="Shift hours, commission agreement, or tower gate..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={`w-full rounded-xl px-3.5 py-2 text-sm border focus:outline-none focus:border-blue-500 resize-none ${
                isDark
                  ? 'bg-[#181818] border-[#333333] text-white placeholder-[#666666]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400'
              }`}
            />
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className={`px-4 py-2.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                isDark
                  ? 'bg-[#2a2a2a] hover:bg-[#333333] border-[#3a3a3a] text-[#cccccc]'
                  : 'bg-white hover:bg-gray-50 border-gray-300 text-gray-700'
              }`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="bg-[#89c900] hover:bg-[#7bb700] active:bg-[#6fa500] disabled:opacity-50 text-gray-950 font-semibold px-5 py-2.5 rounded-xl text-xs flex items-center gap-2 transition cursor-pointer shadow-sm"
            >
              {saving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              <span>{isEditing ? 'Save Changes' : 'Create & Generate QR'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
