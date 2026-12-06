import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabaseServer';
import { maskPhoneNumber, phoneFromWhatsAppJid } from '@/lib/phone';
import { buildMediatorPortalUrl } from '@/lib/qr';
import {
  fetchGroupParticipants,
  logoutInstance,
  sendWhatsAppText,
  TERMINAL_DISCONNECT_REASON_CODES,
} from '@/lib/evolutionApi';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function verifyWebhookSecret(provided: string | null): boolean {
  const expected = process.env.N8N_WEBHOOK_SECRET?.trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(provided.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function normalizeWaJid(raw: string): string {
  return raw.trim().toLowerCase().replace(/(\.[0-9]+)?(:[0-9]+)?@/, '@');
}

function extractMessageText(msg: any): string {
  if (!msg || typeof msg !== 'object') return '';
  return String(
    msg.conversation ||
      msg.extendedTextMessage?.text ||
      msg.imageMessage?.caption ||
      msg.videoMessage?.caption ||
      msg.documentMessage?.caption ||
      ''
  );
}

function isIrrelevantMessagePayload(msg: any): boolean {
  if (!msg || typeof msg !== 'object') return true;
  if (
    msg.protocolMessage ||
    msg.reactionMessage ||
    msg.pollUpdateMessage ||
    msg.keepInChatMessage ||
    msg.pinInChatMessage
  ) {
    return true;
  }
  return false;
}

async function sendMatchNotificationsSafe(params: {
  instanceName: string;
  brokerPhone: string | null;
  attribution: any;
  channel: 'GROUP' | 'DIRECT_CHAT';
}): Promise<void> {
  const { instanceName, brokerPhone, attribution, channel } = params;
  const tasks: Promise<unknown>[] = [];

  if (brokerPhone && attribution?.customer_phone_number && attribution?.mediator_name) {
    const overlapNote =
      Number(attribution.concurrent_pending_scans) > 1
        ? `\nNote: ${attribution.concurrent_pending_scans} overlapping scans were active.`
        : '';
    const brokerText =
      `New referral confirmed!\n` +
      `Customer: ${attribution.customer_phone_number}\n` +
      `Referred by: ${attribution.mediator_name}` +
      overlapNote;

    tasks.push(sendWhatsAppText(instanceName, brokerPhone, brokerText, 6_000));
  }

  if (attribution?.mediator_phone && attribution?.customer_phone_number) {
    const maskedCustomer = maskPhoneNumber(attribution.customer_phone_number);
    const actionPhrase =
      channel === 'DIRECT_CHAT' ? 'contacted the broker' : 'joined the group';
    const portalSuffix = attribution.mediator_portal_token
      ? `\n\nView your referrals: ${buildMediatorPortalUrl(attribution.mediator_portal_token)}`
      : '';
    const mediatorText = `New confirmed referral: client ${maskedCustomer} ${actionPhrase} via your QR code.${portalSuffix}`;

    tasks.push(sendWhatsAppText(instanceName, attribution.mediator_phone, mediatorText, 6_000));
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export async function POST(request: NextRequest) {
  if (!verifyWebhookSecret(request.headers.get('x-webhook-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const event = String(body?.event || '').toLowerCase().trim();
  const instanceName = String(body?.instance || '').trim();
  if (!event || !instanceName) {
    return new NextResponse(null, { status: 204 });
  }

  // =========================================================================
  // 1. FAST NOISE FILTER (absorbs 99% of bulk-send echo traffic in ~1ms)
  // =========================================================================
  if (event === 'messages.upsert') {
    const key = body?.data?.key || {};
    const remoteJid = String(key?.remoteJid || '').trim().toLowerCase();

    // Outgoing messages sent by the broker (bulk campaigns, welcome messages, replies)
    if (key?.fromMe === true) {
      return new NextResponse(null, { status: 204 });
    }
    // WhatsApp Status stories / broadcast lists / newsletters
    if (
      !remoteJid ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@broadcast') ||
      remoteJid.endsWith('@newsletter')
    ) {
      return new NextResponse(null, { status: 204 });
    }
    if (isIrrelevantMessagePayload(body?.data?.message)) {
      return new NextResponse(null, { status: 204 });
    }
  } else if (event === 'group-participants.update') {
    const action = String(body?.data?.action || '').toLowerCase();
    const groupId = String(body?.data?.id || '').toLowerCase();
    if (action !== 'add' || !groupId.endsWith('@g.us')) {
      return new NextResponse(null, { status: 204 });
    }
  } else if (event === 'connection.update') {
    const state = String(body?.data?.state || '').toLowerCase();
    // Routine auto-reconnect intermediate state: never touch DB
    if (state === 'connecting' || !state) {
      return new NextResponse(null, { status: 204 });
    }
  } else if (event !== 'status.instance') {
    return new NextResponse(null, { status: 204 });
  }

  const admin = createServerSupabase();
  const nowIso = new Date().toISOString();

  // =========================================================================
  // 2. CONNECTION_UPDATE / STATUS_INSTANCE (Pillar 2 — Verified Terminal Codes)
  // =========================================================================
  if (event === 'connection.update' || event === 'status.instance') {
    const { data: rows, error: findErr } = await admin
      .from('tenant_whatsapp_instances')
      .select('tenant_id, instance_name, pending_instance_name, status, connected_at, evolution_data')
      .or(`instance_name.eq.${instanceName},pending_instance_name.eq.${instanceName}`)
      .limit(1);

    if (findErr) {
      console.error('[webhooks/evolution] DB lookup failed:', findErr.message);
      return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
    }

    const row = rows?.[0];
    if (!row) {
      return new NextResponse(null, { status: 204 });
    }

    const state =
      event === 'status.instance'
        ? String(body?.data?.status || '').toLowerCase()
        : String(body?.data?.state || '').toLowerCase();
    const reasonCode = Number(
      body?.data?.statusReason ?? body?.data?.disconnectionReasonCode ?? 0
    );

    if (state === 'open') {
      const ownerJid = String(body?.data?.wuid || body?.sender || '').trim();
      const ownerPhone = phoneFromWhatsAppJid(ownerJid);
      const nextEvoData = {
        ...(row.evolution_data || {}),
        ...(ownerPhone
          ? { connected_phone: ownerPhone, connected_phone_instance: instanceName }
          : {}),
      };

      if (row.pending_instance_name === instanceName) {
        const { data: promo, error: promoErr } = await admin.rpc(
          'promote_pending_whatsapp_instance',
          {
            p_tenant_id: row.tenant_id,
            p_pending_instance_name: instanceName,
          }
        );
        if (promoErr) {
          console.error('[webhooks/evolution] Promote RPC failed:', promoErr.message);
          return NextResponse.json({ error: 'Promotion failed' }, { status: 500 });
        }
        if (ownerPhone) {
          await admin
            .from('tenant_whatsapp_instances')
            .update({ evolution_data: nextEvoData })
            .eq('tenant_id', row.tenant_id);
        }
        const prevName = (promo as any)?.previous_instance_name;
        if (prevName && prevName !== instanceName) {
          await logoutInstance(prevName).catch(() => {});
        }
      } else if (row.instance_name === instanceName) {
        const { error: updErr } = await admin
          .from('tenant_whatsapp_instances')
          .update({
            status: 'connected',
            connected_at: row.connected_at || nowIso,
            last_checked_at: nowIso,
            qr_code: null,
            qr_expires_at: null,
            evolution_data: nextEvoData,
            updated_at: nowIso,
          })
          .eq('tenant_id', row.tenant_id);

        if (updErr) {
          return NextResponse.json({ error: 'State persistence failed' }, { status: 500 });
        }
      }

      return NextResponse.json({ ok: true, state: 'connected' });
    }

    // Verified terminal disconnection codes from Evolution API v2.3.7 whatsapp.baileys.service.ts:
    //   codesToNotReconnect = [401 (loggedOut), 403 (forbidden), 402, 406]
    // Plus `status.instance` === 'closed' (emitted exclusively when !shouldReconnect)
    // Plus `state === 'refused'` when QR scan limit expires while status === 'connecting'.
    const isTerminalClose =
      (state === 'close' && TERMINAL_DISCONNECT_REASON_CODES.has(reasonCode)) ||
      (event === 'status.instance' && state === 'closed');

    if (isTerminalClose && row.instance_name === instanceName) {
      const { error: updErr } = await admin
        .from('tenant_whatsapp_instances')
        .update({
          status: 'disconnected',
          qr_code: null,
          qr_expires_at: null,
          last_checked_at: nowIso,
          updated_at: nowIso,
        })
        .eq('tenant_id', row.tenant_id);

      if (updErr) {
        return NextResponse.json({ error: 'Disconnect persistence failed' }, { status: 500 });
      }
      return NextResponse.json({ ok: true, state: 'disconnected', reasonCode });
    }

    if (state === 'refused') {
      if (row.pending_instance_name === instanceName) {
        await admin
          .from('tenant_whatsapp_instances')
          .update({
            pending_instance_name: null,
            qr_code: null,
            qr_expires_at: null,
            status: row.status === 'connecting' ? 'disconnected' : row.status,
            updated_at: nowIso,
          })
          .eq('tenant_id', row.tenant_id);
      } else if (row.instance_name === instanceName && row.status === 'connecting') {
        await admin
          .from('tenant_whatsapp_instances')
          .update({
            status: 'disconnected',
            qr_code: null,
            qr_expires_at: null,
            updated_at: nowIso,
          })
          .eq('tenant_id', row.tenant_id);
      }
      return NextResponse.json({ ok: true, state: 'qr_refused' });
    }

    return new NextResponse(null, { status: 204 });
  }

  // =========================================================================
  // 3. RESOLVE TENANT REFERRAL CONFIG FOR REFERRAL EVENTS
  // =========================================================================
  const { data: cfgRows, error: cfgErr } = await admin.rpc(
    'get_referral_config_by_instance',
    { p_instance_name: instanceName }
  );

  if (cfgErr) {
    console.error('[webhooks/evolution] get_referral_config_by_instance failed:', cfgErr.message);
    return NextResponse.json({ error: 'Config lookup failed' }, { status: 500 });
  }

  const cfg = Array.isArray(cfgRows) && cfgRows.length > 0 ? cfgRows[0] : null;
  if (!cfg || cfg.is_active !== true) {
    return new NextResponse(null, { status: 204 });
  }

  const brokerSenderPhone =
    phoneFromWhatsAppJid(String(body?.sender || '')) || cfg.broker_whatsapp_number || null;

  // =========================================================================
  // 4. GROUP_PARTICIPANTS_UPDATE (action === 'add')
  // =========================================================================
  if (event === 'group-participants.update') {
    const targetGroupJid = String(body?.data?.id || '').trim();
    if (!cfg.whatsapp_group_jid || cfg.whatsapp_group_jid !== targetGroupJid) {
      return new NextResponse(null, { status: 204 });
    }

    const participants = Array.isArray(body?.data?.participants)
      ? body.data.participants
      : [];
    if (participants.length === 0) {
      return new NextResponse(null, { status: 204 });
    }

    let groupDirectoryCache: any[] | null = null;
    const outcomes: any[] = [];

    for (const p of participants) {
      let rawJid = '';
      if (typeof p === 'string') {
        rawJid = p.trim();
      } else if (p && typeof p === 'object') {
        const candidates = [p.phoneNumber, p.jid, p.id, p.lid].filter(
          (v) => typeof v === 'string'
        );
        const waNet = candidates.find((v) => v.toLowerCase().endsWith('@s.whatsapp.net'));
        rawJid = (waNet || candidates[0] || '').trim();
      }
      if (!rawJid) continue;

      const normalizedJid = normalizeWaJid(rawJid);
      let resolvedPhone = phoneFromWhatsAppJid(normalizedJid);

      // Best-effort @lid lookup via Evolution group directory (never fabricates digits from @lid)
      if (!resolvedPhone && normalizedJid.endsWith('@lid')) {
        if (groupDirectoryCache === null) {
          groupDirectoryCache = await fetchGroupParticipants(
            instanceName,
            targetGroupJid,
            5_000
          ).catch(() => []);
        }
        const match = groupDirectoryCache.find((member: any) => {
          const mLid = typeof member?.lid === 'string' ? normalizeWaJid(member.lid) : '';
          const mId = typeof member?.id === 'string' ? normalizeWaJid(member.id) : '';
          return mLid === normalizedJid || mId === normalizedJid;
        });
        if (match) {
          const candidates = [match.phoneNumber, match.jid, match.id].filter(
            (v) => typeof v === 'string'
          );
          for (const c of candidates) {
            const ph = phoneFromWhatsAppJid(normalizeWaJid(c));
            if (ph) {
              resolvedPhone = ph;
              break;
            }
          }
        }
      }

      const { data: attr, error: attrErr } = await admin.rpc('attribute_referral_from_join', {
        p_tenant_id: cfg.tenant_id,
        p_whatsapp_group_id: targetGroupJid,
        p_participant_jid: normalizedJid,
        p_customer_phone: resolvedPhone,
        p_joined_at: nowIso,
        p_window_seconds: cfg.correlation_window_seconds ?? 300,
        p_raw_payload: body,
        p_channel: 'GROUP',
        p_ref_code: null,
        p_external_event_id: null,
        p_message_excerpt: null,
      });

      if (attrErr) {
        console.error('[webhooks/evolution] Group attribution RPC failed:', attrErr.message);
        return NextResponse.json({ error: 'Attribution persistence failed' }, { status: 500 });
      }

      outcomes.push(attr);
      if ((attr as any)?.outcome === 'MATCHED') {
        await sendMatchNotificationsSafe({
          instanceName,
          brokerPhone: brokerSenderPhone,
          attribution: attr,
          channel: 'GROUP',
        });
      }
    }

    return NextResponse.json({ ok: true, outcomes });
  }

  // =========================================================================
  // 5. MESSAGES_UPSERT (fromMe === false: Direct Chat & Target Group @lid fallback)
  // =========================================================================
  if (event === 'messages.upsert') {
    const data = body?.data || {};
    const key = data?.key || {};
    const rawRemoteJid = String(key?.remoteJid || '').trim();
    const normalizedRemote = normalizeWaJid(rawRemoteJid);
    const msgId = typeof key?.id === 'string' && key.id.trim() ? key.id.trim() : null;

    // 5A. Target Group Message (conserves group referral attribution if join arrived with unresolved @lid)
    if (normalizedRemote.endsWith('@g.us')) {
      if (
        cfg.referral_mode !== 'GROUP' ||
        !cfg.whatsapp_group_jid ||
        normalizeWaJid(cfg.whatsapp_group_jid) !== normalizedRemote
      ) {
        return new NextResponse(null, { status: 204 });
      }

      // Check if there is an active PENDING GROUP scan before invoking attribution on group chatter
      const { count: pendingGroupScans, error: scanCheckErr } = await admin
        .from('qr_scans')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', cfg.tenant_id)
        .eq('channel', 'GROUP')
        .eq('status', 'PENDING')
        .gte('expires_at', nowIso);

      if (scanCheckErr) {
        return NextResponse.json({ error: 'Scan lookup failed' }, { status: 500 });
      }
      if (!pendingGroupScans || pendingGroupScans === 0) {
        return new NextResponse(null, { status: 204 });
      }

      const senderCandidates = [
        key?.participantAlt,
        key?.participant,
        data?.participant,
      ].filter((v) => typeof v === 'string' && v.trim());
      const waNetSender = senderCandidates.find((v) =>
        normalizeWaJid(v).endsWith('@s.whatsapp.net')
      );
      if (!waNetSender) {
        return new NextResponse(null, { status: 204 });
      }

      const participantJid = normalizeWaJid(waNetSender);
      const participantPhone = phoneFromWhatsAppJid(participantJid);
      if (!participantPhone) {
        return new NextResponse(null, { status: 204 });
      }

      const { data: attr, error: attrErr } = await admin.rpc('attribute_referral_from_join', {
        p_tenant_id: cfg.tenant_id,
        p_whatsapp_group_id: cfg.whatsapp_group_jid,
        p_participant_jid: participantJid,
        p_customer_phone: participantPhone,
        p_joined_at: nowIso,
        p_window_seconds: cfg.correlation_window_seconds ?? 300,
        p_raw_payload: {},
        p_channel: 'GROUP',
        p_ref_code: null,
        p_external_event_id: msgId ? `grpmsg:${msgId}` : null,
        p_message_excerpt: null,
      });

      if (attrErr) {
        console.error('[webhooks/evolution] Group msg attribution failed:', attrErr.message);
        return NextResponse.json({ error: 'Group message attribution failed' }, { status: 500 });
      }

      if ((attr as any)?.outcome === 'MATCHED') {
        await sendMatchNotificationsSafe({
          instanceName,
          brokerPhone: brokerSenderPhone,
          attribution: attr,
          channel: 'GROUP',
        });
      }

      return NextResponse.json({ ok: true, outcome: (attr as any)?.outcome || 'PROCESSED' });
    }

    // 5B. Direct 1:1 Private Message (@s.whatsapp.net or @lid with alt JID)
    if (cfg.referral_mode !== 'DIRECT_CHAT') {
      return new NextResponse(null, { status: 204 });
    }

    const jidCandidates = [
      key?.remoteJidAlt,
      key?.senderPn,
      rawRemoteJid,
    ].filter((v) => typeof v === 'string' && v.trim());

    const preferredWaNet = jidCandidates.find((v) =>
      normalizeWaJid(v).endsWith('@s.whatsapp.net')
    );
    const chosenJid = normalizeWaJid(preferredWaNet || rawRemoteJid);
    if (!chosenJid.endsWith('@s.whatsapp.net') && !chosenJid.endsWith('@lid')) {
      return new NextResponse(null, { status: 204 });
    }

    const resolvedPhone = phoneFromWhatsAppJid(chosenJid);
    const text = extractMessageText(data?.message);
    const refMatch = text.match(/\[Ref:\s*([A-Za-z0-9]{8,16})\]/i);
    const refCode = refMatch ? refMatch[1].toUpperCase() : null;
    const excerpt = refCode ? null : text.replace(/\s+/g, ' ').trim().slice(0, 80) || null;

    const { data: attr, error: attrErr } = await admin.rpc('attribute_referral_from_join', {
      p_tenant_id: cfg.tenant_id,
      p_whatsapp_group_id: 'DIRECT_CHAT',
      p_participant_jid: chosenJid,
      p_customer_phone: resolvedPhone,
      p_joined_at: nowIso,
      p_window_seconds: cfg.correlation_window_seconds ?? 300,
      p_raw_payload: {},
      p_channel: 'DIRECT_CHAT',
      p_ref_code: refCode,
      p_external_event_id: msgId,
      p_message_excerpt: excerpt,
    });

    if (attrErr) {
      console.error('[webhooks/evolution] Direct chat attribution failed:', attrErr.message);
      return NextResponse.json({ error: 'Direct chat attribution failed' }, { status: 500 });
    }

    if ((attr as any)?.outcome === 'MATCHED') {
      await sendMatchNotificationsSafe({
        instanceName,
        brokerPhone: brokerSenderPhone,
        attribution: attr,
        channel: 'DIRECT_CHAT',
      });
    }

    return NextResponse.json({ ok: true, outcome: (attr as any)?.outcome || 'PROCESSED' });
  }

  return new NextResponse(null, { status: 204 });
}
