import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedTenant, isAuthError } from '@/lib/auth';
import { createServerSupabase } from '@/lib/supabaseServer';
import { normalizePhoneE164 } from '@/lib/phone';
import { buildMediatorQrUrl } from '@/lib/qr';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const updateMediatorSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone_number: z.string().trim().min(6).max(30).optional(),
  building_label: z.string().trim().max(255).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  let tenant;
  try {
    tenant = await getAuthenticatedTenant();
  } catch (e) {
    if (isAuthError(e)) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Invalid mediator ID' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = updateMediatorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid update payload' },
      { status: 400 }
    );
  }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.building_label !== undefined) updates.building_label = parsed.data.building_label || null;
  if (parsed.data.notes !== undefined) updates.notes = parsed.data.notes || null;
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;

  if (parsed.data.phone_number !== undefined) {
    const normalizedPhone = normalizePhoneE164(parsed.data.phone_number, '971');
    if (!normalizedPhone) {
      return NextResponse.json(
        { error: 'Please enter a valid phone number (e.g. +971501234567).' },
        { status: 400 }
      );
    }
    updates.phone_number = normalizedPhone;
  }

  const admin = createServerSupabase();
  const { data: updated, error } = await admin
    .from('mediators')
    .update(updates)
    .eq('id', id)
    .eq('tenant_id', tenant.tenantId)
    .select('id, name, phone_number, building_label, notes, qr_token, status, created_at, updated_at')
    .maybeSingle();

  if (error) {
    if (error.code === '23505') {
      return NextResponse.json(
        { error: 'Another mediator already uses this phone number.' },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!updated) {
    return NextResponse.json({ error: 'Mediator not found' }, { status: 404 });
  }

  return NextResponse.json({
    success: true,
    mediator: {
      ...updated,
      qr_url: buildMediatorQrUrl(updated.qr_token),
    },
  });
}
