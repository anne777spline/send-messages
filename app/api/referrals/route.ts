import { NextResponse } from 'next/server';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';

const VALID_REFERRAL_STATUSES = new Set([
  'CONFIRMED',
  'CONTACTED',
  'DEAL_CLOSED',
  'COMMISSION_PAID',
]);

export async function GET(request: Request) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const mediatorId = searchParams.get('mediatorId')?.trim() || '';
  const statusFilter = searchParams.get('status')?.trim().toUpperCase() || '';
  const search = searchParams.get('search')?.trim().toLowerCase() || '';

  const admin = createServerSupabase();

  const [
    { data: mediators, error: medErr },
    { data: scans, error: scanErr },
    { data: allReferrals, error: refErr },
    { data: diagnosticEvents, error: diagErr },
  ] = await Promise.all([
    admin
      .from('mediators')
      .select('id, name, phone_number, building_label, status')
      .eq('tenant_id', tenant.tenantId),
    admin
      .from('qr_scans')
      .select('id, mediator_id, status')
      .eq('tenant_id', tenant.tenantId),
    admin
      .from('referrals')
      .select(
        'id, mediator_id, scan_id, customer_phone_number, customer_wa_jid, whatsapp_group_id, joined_at, attribution_delta_seconds, concurrent_pending_scans, status, notes, created_at, updated_at'
      )
      .eq('tenant_id', tenant.tenantId)
      .order('joined_at', { ascending: false })
      .limit(500),
    admin
      .from('group_join_events')
      .select(
        'id, whatsapp_group_id, participant_jid, resolved_phone_number, joined_at, resolution_outcome, active_pending_scans, diagnostic_candidate_ids, created_at'
      )
      .eq('tenant_id', tenant.tenantId)
      .in('resolution_outcome', ['UNRESOLVED_LID', 'UNMATCHED_NO_SCAN'])
      .order('joined_at', { ascending: false })
      .limit(100),
  ]);

  if (medErr || scanErr || refErr || diagErr) {
    const msg = medErr?.message || scanErr?.message || refErr?.message || diagErr?.message;
    return NextResponse.json({ error: msg || 'Failed to load referrals' }, { status: 500 });
  }

  const mediatorMap = new Map<
    string,
    { id: string; name: string; phone_number: string; building_label: string | null; status: string }
  >();
  let activeMediators = 0;
  for (const m of mediators || []) {
    mediatorMap.set(m.id, m);
    if (m.status === 'ACTIVE') activeMediators += 1;
  }

  const scanToMediator = new Map<string, string>();
  let totalValidScans = 0;
  let inactiveScans = 0;
  for (const s of scans || []) {
    scanToMediator.set(s.id, s.mediator_id);
    if (s.status === 'INACTIVE_MEDIATOR') {
      inactiveScans += 1;
    } else {
      totalValidScans += 1;
    }
  }

  const referralsList = allReferrals || [];
  const confirmedCount = referralsList.length;
  const overlapCount = referralsList.filter((r) => (r.concurrent_pending_scans ?? 1) > 1).length;
  const conversionRate =
    totalValidScans > 0 ? Number(((confirmedCount / totalValidScans) * 100).toFixed(1)) : 0;

  const diagList = diagnosticEvents || [];
  let unresolvedLidCount = 0;
  let unresolvedLidWithActiveScanCount = 0;

  const enrichedDiagnostics = diagList.map((ev) => {
    if (ev.resolution_outcome === 'UNRESOLVED_LID') {
      unresolvedLidCount += 1;
      if ((ev.active_pending_scans ?? 0) > 0) {
        unresolvedLidWithActiveScanCount += 1;
      }
    }

    const candidateScanIds: string[] = Array.isArray(ev.diagnostic_candidate_ids)
      ? ev.diagnostic_candidate_ids
      : [];
    const seenMediatorIds = new Set<string>();
    const candidateMediators: Array<{
      mediator_id: string;
      mediator_name: string;
      building_label: string | null;
    }> = [];

    for (const scanId of candidateScanIds) {
      const mId = scanToMediator.get(scanId);
      if (!mId || seenMediatorIds.has(mId)) continue;
      seenMediatorIds.add(mId);
      const med = mediatorMap.get(mId);
      if (med) {
        candidateMediators.push({
          mediator_id: med.id,
          mediator_name: med.name,
          building_label: med.building_label,
        });
      }
    }

    return {
      ...ev,
      candidate_mediators: candidateMediators,
    };
  });

  const filteredReferrals = referralsList
    .map((r) => {
      const med = mediatorMap.get(r.mediator_id);
      return {
        ...r,
        mediator_name: med?.name || 'Unknown Mediator',
        mediator_phone: med?.phone_number || null,
        mediator_building: med?.building_label || null,
      };
    })
    .filter((r) => {
      if (mediatorId && r.mediator_id !== mediatorId) return false;
      if (statusFilter && VALID_REFERRAL_STATUSES.has(statusFilter) && r.status !== statusFilter) {
        return false;
      }
      if (search) {
        return (
          r.customer_phone_number.toLowerCase().includes(search) ||
          r.mediator_name.toLowerCase().includes(search) ||
          (r.mediator_building || '').toLowerCase().includes(search) ||
          (r.notes || '').toLowerCase().includes(search)
        );
      }
      return true;
    });

  return NextResponse.json({
    success: true,
    summary: {
      total_mediators: (mediators || []).length,
      active_mediators: activeMediators,
      total_scans: totalValidScans,
      inactive_scans: inactiveScans,
      confirmed_referrals: confirmedCount,
      conversion_rate: conversionRate,
      overlap_referrals_count: overlapCount,
      unresolved_lid_count: unresolvedLidCount,
      unresolved_lid_with_active_scan_count: unresolvedLidWithActiveScanCount,
    },
    referrals: filteredReferrals,
    diagnostics: enrichedDiagnostics,
  });
}
