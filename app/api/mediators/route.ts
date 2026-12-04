import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import { normalizePhoneE164 } from '@/lib/phone';
import { buildMediatorQrUrl, generateQrToken } from '@/lib/qr';

const createMediatorSchema = z.object({
  name: z.string().trim().min(2, 'Mediator name must be at least 2 characters').max(120),
  phone_number: z.string().trim().min(6, 'Phone number is required').max(30),
  building_label: z.string().trim().max(255).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export async function GET(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const search = searchParams.get('search')?.trim().toLowerCase() || '';
  const statusFilter = searchParams.get('status')?.trim().toUpperCase() || '';

  const admin = createServerSupabase();

  let query = admin
    .from('mediators')
    .select('id, name, phone_number, building_label, notes, qr_token, status, created_at, updated_at')
    .eq('tenant_id', tenant.tenantId)
    .order('created_at', { ascending: false });

  if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') {
    query = query.eq('status', statusFilter);
  }

  const { data: mediators, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const list = mediators || [];
  if (list.length === 0) {
    return NextResponse.json({ success: true, mediators: [] });
  }

  const [{ data: scans }, { data: referrals }] = await Promise.all([
    admin
      .from('qr_scans')
      .select('mediator_id, status')
      .eq('tenant_id', tenant.tenantId),
    admin
      .from('referrals')
      .select('mediator_id, joined_at, status')
      .eq('tenant_id', tenant.tenantId),
  ]);

  const statsMap = new Map<
    string,
    {
      total_scans: number;
      inactive_scans: number;
      confirmed_referrals: number;
      paid_commissions: number;
      last_referral_at: string | null;
    }
  >();

  for (const m of list) {
    statsMap.set(m.id, {
      total_scans: 0,
      inactive_scans: 0,
      confirmed_referrals: 0,
      paid_commissions: 0,
      last_referral_at: null,
    });
  }

  for (const s of scans || []) {
    const st = statsMap.get(s.mediator_id);
    if (!st) continue;
    if (s.status === 'INACTIVE_MEDIATOR') {
      st.inactive_scans += 1;
    } else {
      st.total_scans += 1;
    }
  }

  for (const r of referrals || []) {
    const st = statsMap.get(r.mediator_id);
    if (!st) continue;
    st.confirmed_referrals += 1;
    if (r.status === 'COMMISSION_PAID') st.paid_commissions += 1;
    if (!st.last_referral_at || r.joined_at > st.last_referral_at) {
      st.last_referral_at = r.joined_at;
    }
  }

  const enriched = list
    .map((m) => {
      const st = statsMap.get(m.id)!;
      const conversionRate =
        st.total_scans > 0 ? Number(((st.confirmed_referrals / st.total_scans) * 100).toFixed(1)) : 0;
      return {
        ...m,
        qr_url: buildMediatorQrUrl(m.qr_token),
        ...st,
        conversion_rate: conversionRate,
      };
    })
    .filter((m) => {
      if (!search) return true;
      return (
        m.name.toLowerCase().includes(search) ||
        m.phone_number.toLowerCase().includes(search) ||
        (m.building_label || '').toLowerCase().includes(search)
      );
    });

  return NextResponse.json({ success: true, mediators: enriched });
}

export async function POST(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = createMediatorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid mediator payload' },
      { status: 400 }
    );
  }

  const normalizedPhone = normalizePhoneE164(parsed.data.phone_number, '971');
  if (!normalizedPhone) {
    return NextResponse.json(
      { error: 'Please enter a valid phone number (e.g. +971501234567 or 0501234567).' },
      { status: 400 }
    );
  }

  const admin = createServerSupabase();
  const qrToken = generateQrToken(22);

  const { data: created, error } = await admin
    .from('mediators')
    .insert({
      tenant_id: tenant.tenantId,
      name: parsed.data.name,
      phone_number: normalizedPhone,
      building_label: parsed.data.building_label || null,
      notes: parsed.data.notes || null,
      qr_token: qrToken,
      status: 'ACTIVE',
    })
    .select('id, name, phone_number, building_label, notes, qr_token, status, created_at, updated_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      return NextResponse.json(
        { error: 'A mediator with this phone number is already registered.' },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    {
      success: true,
      mediator: {
        ...created,
        qr_url: buildMediatorQrUrl(created.qr_token),
        total_scans: 0,
        inactive_scans: 0,
        confirmed_referrals: 0,
        paid_commissions: 0,
        conversion_rate: 0,
        last_referral_at: null,
      },
    },
    { status: 201 }
  );
}
