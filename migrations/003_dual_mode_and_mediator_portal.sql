-- ============================================================
-- Migración 003: Dual Referral Mode (GROUP + DIRECT_CHAT),
--                Mediator PWA Portal, Direct Chat Review Queue,
--                Webhook Idempotency & Message Privacy
-- Proyecto: send-messages (Broker Assistant)
--
-- Una sola transacción: si falla preflight, DDL o postflight,
-- no queda nada aplicado.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 0. PREFLIGHT
-- ------------------------------------------------------------
DO $preflight$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT unnest(ARRAY[
      'tenant_referral_settings',
      'mediators',
      'qr_scans',
      'referrals',
      'group_join_events'
    ]) AS tbl
  LOOP
    IF to_regclass('public.' || r.tbl) IS NULL THEN
      RAISE EXCEPTION 'PREFLIGHT: falta la tabla public.% (aplica migración 002 primero)', r.tbl;
    END IF;
  END LOOP;
END
$preflight$;

-- ------------------------------------------------------------
-- 1. tenant_referral_settings: modo dual GROUP / DIRECT_CHAT
-- ------------------------------------------------------------
ALTER TABLE public.tenant_referral_settings
  ALTER COLUMN whatsapp_group_invite_url DROP NOT NULL;

ALTER TABLE public.tenant_referral_settings
  ADD COLUMN IF NOT EXISTS referral_mode TEXT NOT NULL DEFAULT 'GROUP',
  ADD COLUMN IF NOT EXISTS broker_whatsapp_number VARCHAR(30),
  ADD COLUMN IF NOT EXISTS direct_chat_welcome_text TEXT NOT NULL DEFAULT 'Hi, I am interested in properties';

ALTER TABLE public.tenant_referral_settings
  DROP CONSTRAINT IF EXISTS chk_trs_referral_mode,
  ADD CONSTRAINT chk_trs_referral_mode
    CHECK (referral_mode IN ('GROUP', 'DIRECT_CHAT'));

ALTER TABLE public.tenant_referral_settings
  DROP CONSTRAINT IF EXISTS chk_trs_broker_phone_e164,
  ADD CONSTRAINT chk_trs_broker_phone_e164
    CHECK (broker_whatsapp_number IS NULL OR broker_whatsapp_number ~ '^\+[1-9][0-9]{6,19}$');

ALTER TABLE public.tenant_referral_settings
  DROP CONSTRAINT IF EXISTS chk_trs_mode_config,
  ADD CONSTRAINT chk_trs_mode_config
    CHECK (
      (referral_mode = 'GROUP' AND whatsapp_group_invite_url IS NOT NULL)
      OR
      (referral_mode = 'DIRECT_CHAT' AND broker_whatsapp_number IS NOT NULL)
    );

-- ------------------------------------------------------------
-- 2. mediators: portal_token criptográfico independiente de qr_token
-- ------------------------------------------------------------
ALTER TABLE public.mediators
  ADD COLUMN IF NOT EXISTS portal_token VARCHAR(32);

-- Backfill de mediadores existentes con token aleatorio criptográfico (24 chars URL-safe)
UPDATE public.mediators
   SET portal_token = substr(
         translate(
           encode(extensions.gen_random_bytes(24), 'base64'),
           '+/=',
           'AB9'
         ),
         1,
         24
       )
 WHERE portal_token IS NULL;

ALTER TABLE public.mediators
  ALTER COLUMN portal_token SET NOT NULL;

ALTER TABLE public.mediators
  DROP CONSTRAINT IF EXISTS uq_mediators_portal_token,
  ADD CONSTRAINT uq_mediators_portal_token UNIQUE (portal_token);

ALTER TABLE public.mediators
  DROP CONSTRAINT IF EXISTS chk_mediators_tokens_distinct,
  ADD CONSTRAINT chk_mediators_tokens_distinct CHECK (portal_token <> qr_token);

-- ------------------------------------------------------------
-- 3. qr_scans: canal y ref_code único (>= 8 chars) entre pendientes del tenant
-- ------------------------------------------------------------
ALTER TABLE public.qr_scans
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'GROUP',
  ADD COLUMN IF NOT EXISTS ref_code VARCHAR(16);

ALTER TABLE public.qr_scans
  DROP CONSTRAINT IF EXISTS chk_qr_scans_channel,
  ADD CONSTRAINT chk_qr_scans_channel
    CHECK (channel IN ('GROUP', 'DIRECT_CHAT'));

ALTER TABLE public.qr_scans
  DROP CONSTRAINT IF EXISTS chk_qr_scans_ref_code_len,
  ADD CONSTRAINT chk_qr_scans_ref_code_len
    CHECK (ref_code IS NULL OR char_length(ref_code) >= 8);

CREATE UNIQUE INDEX IF NOT EXISTS uq_qr_scans_tenant_pending_ref_code
  ON public.qr_scans(tenant_id, ref_code)
  WHERE status = 'PENDING' AND ref_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_qr_scans_pending_channel_lifo
  ON public.qr_scans(tenant_id, channel, scanned_at DESC, id DESC)
  WHERE status = 'PENDING';

-- ------------------------------------------------------------
-- 4. referrals: canal de atribución
-- ------------------------------------------------------------
ALTER TABLE public.referrals
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'GROUP';

ALTER TABLE public.referrals
  DROP CONSTRAINT IF EXISTS chk_referrals_channel,
  ADD CONSTRAINT chk_referrals_channel
    CHECK (channel IN ('GROUP', 'DIRECT_CHAT'));

-- ------------------------------------------------------------
-- 5. group_join_events: idempotencia, cola de revisión y privacidad
-- ------------------------------------------------------------
ALTER TABLE public.group_join_events
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'GROUP',
  ADD COLUMN IF NOT EXISTS external_event_id TEXT,
  ADD COLUMN IF NOT EXISTS candidate_scan_id UUID,
  ADD COLUMN IF NOT EXISTS candidate_mediator_id UUID,
  ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS message_excerpt VARCHAR(80);

ALTER TABLE public.group_join_events
  DROP CONSTRAINT IF EXISTS chk_gje_channel,
  ADD CONSTRAINT chk_gje_channel
    CHECK (channel IN ('GROUP', 'DIRECT_CHAT'));

ALTER TABLE public.group_join_events
  DROP CONSTRAINT IF EXISTS chk_gje_outcome,
  ADD CONSTRAINT chk_gje_outcome
    CHECK (resolution_outcome IN (
      'MATCHED',
      'DUPLICATE_CUSTOMER',
      'UNMATCHED_NO_SCAN',
      'UNRESOLVED_LID',
      'PROVISIONAL_SINGLE_SCAN',
      'AMBIGUOUS_MULTIPLE_SCANS'
    ));

ALTER TABLE public.group_join_events
  DROP CONSTRAINT IF EXISTS chk_gje_review_status,
  ADD CONSTRAINT chk_gje_review_status
    CHECK (review_status IN ('NONE', 'PENDING', 'APPROVED', 'DISMISSED'));

ALTER TABLE public.group_join_events
  DROP CONSTRAINT IF EXISTS fk_gje_candidate_scan,
  ADD CONSTRAINT fk_gje_candidate_scan
    FOREIGN KEY (candidate_scan_id) REFERENCES public.qr_scans(id) ON DELETE SET NULL;

ALTER TABLE public.group_join_events
  DROP CONSTRAINT IF EXISTS fk_gje_candidate_mediator,
  ADD CONSTRAINT fk_gje_candidate_mediator
    FOREIGN KEY (candidate_mediator_id) REFERENCES public.mediators(id) ON DELETE SET NULL;

-- Idempotencia de webhooks: un mismo WhatsApp message ID nunca se procesa dos veces
CREATE UNIQUE INDEX IF NOT EXISTS uq_gje_tenant_channel_external_event
  ON public.group_join_events(tenant_id, channel, external_event_id)
  WHERE external_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_gje_pending_review
  ON public.group_join_events(tenant_id, created_at DESC)
  WHERE review_status = 'PENDING';

-- ------------------------------------------------------------
-- 6. Helper de privacidad: sanitiza y trunca extractos de mensajes (max 60 chars)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sanitize_message_excerpt(p_text TEXT)
RETURNS VARCHAR(80)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clean TEXT;
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' THEN
    RETURN NULL;
  END IF;

  v_clean := p_text;
  -- Remover URLs
  v_clean := regexp_replace(v_clean, 'https?://\S+|www\.\S+', '[link]', 'gi');
  -- Remover correos electrónicos
  v_clean := regexp_replace(v_clean, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g');
  -- Remover secuencias de 6+ dígitos (teléfonos, pasaportes, cuentas)
  v_clean := regexp_replace(v_clean, '\+?[0-9][0-9\s().-]{5,}[0-9]', '[number]', 'g');
  -- Colapsar espacios y saltos de línea
  v_clean := btrim(regexp_replace(v_clean, '\s+', ' ', 'g'));

  IF v_clean = '' THEN
    RETURN NULL;
  END IF;

  IF char_length(v_clean) > 60 THEN
    v_clean := left(v_clean, 57) || '...';
  END IF;

  RETURN v_clean::VARCHAR(80);
END;
$$;

REVOKE ALL ON FUNCTION public.sanitize_message_excerpt(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sanitize_message_excerpt(TEXT) TO service_role;

-- ------------------------------------------------------------
-- 7. RPC #1: get_referral_config_by_instance (ahora incluye referral_mode y broker_whatsapp_number)
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_referral_config_by_instance(TEXT);

CREATE OR REPLACE FUNCTION public.get_referral_config_by_instance(p_instance_name TEXT)
RETURNS TABLE (
  tenant_id                  UUID,
  referral_mode              TEXT,
  broker_whatsapp_number     VARCHAR(30),
  whatsapp_group_jid         TEXT,
  whatsapp_group_name        TEXT,
  correlation_window_seconds INTEGER,
  is_active                  BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_matches INTEGER;
BEGIN
  IF p_instance_name IS NULL OR btrim(p_instance_name) = '' THEN
    RAISE EXCEPTION 'p_instance_name is required' USING ERRCODE = '22023';
  END IF;

  SELECT count(*)
    INTO v_matches
    FROM public.tenant_whatsapp_instances twi
   WHERE twi.instance_name = p_instance_name;

  IF v_matches > 1 THEN
    RAISE EXCEPTION 'Ambiguous instance_name "%": % tenants match', p_instance_name, v_matches
      USING ERRCODE = '21000';
  END IF;

  RETURN QUERY
  SELECT twi.tenant_id,
         trs.referral_mode,
         trs.broker_whatsapp_number,
         trs.whatsapp_group_jid,
         trs.whatsapp_group_name,
         trs.correlation_window_seconds,
         trs.is_active
    FROM public.tenant_whatsapp_instances twi
    JOIN public.tenant_referral_settings trs
      ON trs.tenant_id = twi.tenant_id
   WHERE twi.instance_name = p_instance_name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_referral_config_by_instance(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_referral_config_by_instance(TEXT) TO service_role;

-- ------------------------------------------------------------
-- 8. RPC #2: attribute_referral_from_join (GROUP + DIRECT_CHAT con idempotencia estricta)
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.attribute_referral_from_join(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB);

CREATE OR REPLACE FUNCTION public.attribute_referral_from_join(
  p_tenant_id         UUID,
  p_whatsapp_group_id TEXT,
  p_participant_jid   TEXT,
  p_customer_phone    TEXT,
  p_joined_at         TIMESTAMPTZ,
  p_window_seconds    INTEGER DEFAULT 300,
  p_raw_payload       JSONB DEFAULT '{}'::jsonb,
  p_channel           TEXT DEFAULT 'GROUP',
  p_ref_code          TEXT DEFAULT NULL,
  p_external_event_id TEXT DEFAULT NULL,
  p_message_excerpt   TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_max_claim_attempts CONSTANT INTEGER := 10;

  v_channel               TEXT;
  v_group_id              TEXT;
  v_ext_id                TEXT;
  v_ref_code              TEXT;
  v_sanitized_excerpt     VARCHAR(80);
  v_jid                   TEXT;
  v_raw_lid_user          TEXT;
  v_lid_digits            TEXT;
  v_phone                 TEXT;
  v_phone_digits          TEXT;
  v_window                INTEGER;
  v_join                  TIMESTAMPTZ;
  v_window_start          TIMESTAMPTZ;
  v_window_end            TIMESTAMPTZ;
  v_existing_event        RECORD;
  v_existing_ref_id       UUID;
  v_candidate_id          UUID;
  v_scan                  RECORD;
  v_claimed               BOOLEAN := false;
  v_attempt               INTEGER := 0;
  v_other_pending         INTEGER := 0;
  v_total_candidates      INTEGER := 0;
  v_candidate_ids         UUID[];
  v_single_mediator_id    UUID;
  v_new_referral_id       UUID;
  v_mediator_name         TEXT;
  v_mediator_phone        VARCHAR(30);
  v_mediator_portal_token VARCHAR(32);
  v_delta_seconds         INTEGER;
BEGIN
  -- Normalizar canal
  v_channel := CASE
    WHEN upper(btrim(COALESCE(p_channel, 'GROUP'))) = 'DIRECT_CHAT' THEN 'DIRECT_CHAT'
    ELSE 'GROUP'
  END;

  v_group_id := CASE
    WHEN v_channel = 'DIRECT_CHAT' THEN 'DIRECT_CHAT'
    ELSE btrim(COALESCE(p_whatsapp_group_id, ''))
  END;

  v_ext_id := NULLIF(btrim(COALESCE(p_external_event_id, '')), '');
  v_ref_code := NULLIF(upper(btrim(COALESCE(p_ref_code, ''))), '');

  -- Validación de argumentos
  IF p_tenant_id IS NULL
     OR v_group_id = ''
     OR p_participant_jid IS NULL OR btrim(p_participant_jid) = '' THEN
    RAISE EXCEPTION 'p_tenant_id, group/channel and p_participant_jid are required'
      USING ERRCODE = '22023';
  END IF;

  -- Normalización de JID
  v_jid := regexp_replace(lower(btrim(p_participant_jid)), '(\.[0-9]+)?(:[0-9]+)?@', '@');

  -- Resolución de teléfono (un @lid jamás aporta teléfono propio)
  IF v_jid ~ '^[0-9]{7,20}@s\.whatsapp\.net$' THEN
    v_phone := '+' || split_part(v_jid, '@', 1);
  ELSE
    v_phone := NULLIF(btrim(p_customer_phone), '');
    IF v_phone IS NOT NULL THEN
      v_phone_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');
      IF v_phone_digits LIKE '00%' THEN
        v_phone_digits := substr(v_phone_digits, 3);
      END IF;
      IF v_phone_digits <> '' THEN
        v_phone := '+' || v_phone_digits;
      ELSE
        v_phone := NULL;
      END IF;
    END IF;

    IF v_jid LIKE '%@lid' AND v_phone IS NOT NULL THEN
      v_raw_lid_user := split_part(lower(btrim(p_participant_jid)), '@', 1);
      v_lid_digits   := regexp_replace(split_part(split_part(v_raw_lid_user, ':', 1), '.', 1), '[^0-9]', '', 'g');
      v_phone_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');

      IF v_lid_digits <> '' AND (
           v_phone_digits = v_lid_digits
        OR ltrim(v_phone_digits, '0') = ltrim(v_lid_digits, '0')
        OR v_phone_digits = regexp_replace(v_raw_lid_user, '[^0-9]', '', 'g')
        OR ltrim(v_phone_digits, '0') = ltrim(regexp_replace(v_raw_lid_user, '[^0-9]', '', 'g'), '0')
      ) THEN
        v_phone := NULL;
      END IF;
    END IF;
  END IF;

  v_window       := LEAST(GREATEST(COALESCE(p_window_seconds, 300), 30), 3600);
  v_join         := LEAST(COALESCE(p_joined_at, now()), now() + interval '5 seconds');
  v_window_start := v_join - make_interval(secs => v_window);
  v_window_end   := v_join + interval '5 seconds';

  -- Serializa todas las atribuciones de este tenant + grupo/canal
  PERFORM pg_advisory_xact_lock(
    hashtextextended('referral_attribution|' || p_tenant_id::text || '|' || v_group_id, 0)
  );

  -- 0) Idempotencia de webhook (WhatsApp message ID / external_event_id)
  IF v_ext_id IS NOT NULL THEN
    SELECT g.id, g.resolution_outcome, g.referral_id
      INTO v_existing_event
      FROM public.group_join_events g
     WHERE g.tenant_id = p_tenant_id
       AND g.channel = v_channel
       AND g.external_event_id = v_ext_id
     LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'outcome', 'DUPLICATE_EVENT',
        'original_outcome', v_existing_event.resolution_outcome,
        'referral_id', v_existing_event.referral_id,
        'channel', v_channel
      );
    END IF;
  END IF;

  -- Expiración perezosa
  UPDATE public.qr_scans q
     SET status = 'EXPIRED'
   WHERE q.id IN (
     SELECT s.id
       FROM public.qr_scans s
      WHERE s.tenant_id = p_tenant_id
        AND s.status = 'PENDING'
        AND s.expires_at < v_join
      ORDER BY s.id
      FOR UPDATE SKIP LOCKED
   );

  -- @lid / teléfono no verificable
  IF v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{6,19}$' THEN
    SELECT COALESCE(array_agg(s.id ORDER BY s.scanned_at DESC, s.id DESC), ARRAY[]::UUID[])
      INTO v_candidate_ids
      FROM public.qr_scans s
     WHERE s.tenant_id = p_tenant_id
       AND s.channel = v_channel
       AND s.status = 'PENDING'
       AND s.expires_at >= v_join
       AND s.scanned_at BETWEEN v_window_start AND v_window_end;

    -- En DIRECT_CHAT sin escaneos pendientes no registrar chats ajenos
    IF v_channel = 'DIRECT_CHAT' AND COALESCE(cardinality(v_candidate_ids), 0) = 0 THEN
      RETURN jsonb_build_object('outcome', 'UNMATCHED_NO_SCAN', 'channel', v_channel);
    END IF;

    INSERT INTO public.group_join_events (
      tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
      joined_at, resolution_outcome, active_pending_scans, diagnostic_candidate_ids,
      external_event_id, raw_payload
    ) VALUES (
      p_tenant_id, v_channel, v_group_id, v_jid, NULL,
      v_join, 'UNRESOLVED_LID', COALESCE(cardinality(v_candidate_ids), 0), v_candidate_ids,
      v_ext_id, CASE WHEN v_channel = 'DIRECT_CHAT' THEN '{}'::jsonb ELSE COALESCE(p_raw_payload, '{}'::jsonb) END
    );

    RETURN jsonb_build_object(
      'outcome', 'UNRESOLVED_LID',
      'channel', v_channel,
      'active_pending_scans', COALESCE(cardinality(v_candidate_ids), 0),
      'diagnostic_candidate_ids', to_jsonb(v_candidate_ids)
    );
  END IF;

  -- Cliente ya referido en este grupo/canal: no consume ningún escaneo
  SELECT r.id
    INTO v_existing_ref_id
    FROM public.referrals r
   WHERE r.tenant_id = p_tenant_id
     AND r.whatsapp_group_id = v_group_id
     AND (r.customer_phone_number = v_phone OR r.customer_wa_jid = v_jid)
   LIMIT 1;

  IF v_existing_ref_id IS NOT NULL THEN
    -- En DIRECT_CHAT solo registrar duplicado si el cliente trajo código o había escaneo pendiente
    IF v_channel = 'GROUP' OR v_ref_code IS NOT NULL THEN
      INSERT INTO public.group_join_events (
        tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
        joined_at, resolution_outcome, referral_id, external_event_id, raw_payload
      ) VALUES (
        p_tenant_id, v_channel, v_group_id, v_jid, v_phone,
        v_join, 'DUPLICATE_CUSTOMER', v_existing_ref_id, v_ext_id,
        CASE WHEN v_channel = 'DIRECT_CHAT' THEN '{}'::jsonb ELSE COALESCE(p_raw_payload, '{}'::jsonb) END
      );
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'DUPLICATE_CUSTOMER',
      'channel', v_channel,
      'existing_referral_id', v_existing_ref_id
    );
  END IF;

  -- ============================================================
  -- RAMA A: DIRECT_CHAT (atribución determinista por ref_code >= 8 chars;
  --         sin código válido, NUNCA confirma automáticamente)
  -- ============================================================
  IF v_channel = 'DIRECT_CHAT' THEN
    -- A.1 Coincidencia exacta por ref_code perteneciente al MISMO tenant
    IF v_ref_code IS NOT NULL AND char_length(v_ref_code) >= 8 THEN
      UPDATE public.qr_scans q
         SET status = 'MATCHED',
             matched_at = now()
       WHERE q.tenant_id = p_tenant_id
         AND q.channel = 'DIRECT_CHAT'
         AND q.status = 'PENDING'
         AND q.ref_code = v_ref_code
         AND q.expires_at >= v_join
      RETURNING q.id, q.mediator_id, q.scanned_at INTO v_scan;

      IF FOUND THEN
        v_delta_seconds := GREATEST(0, floor(extract(epoch FROM (v_join - v_scan.scanned_at)))::INTEGER);

        INSERT INTO public.referrals (
          tenant_id, channel, mediator_id, scan_id, customer_phone_number, customer_wa_jid,
          whatsapp_group_id, joined_at, attribution_delta_seconds, concurrent_pending_scans, status
        ) VALUES (
          p_tenant_id, 'DIRECT_CHAT', v_scan.mediator_id, v_scan.id, v_phone, v_jid,
          'DIRECT_CHAT', v_join, v_delta_seconds, 1, 'CONFIRMED'
        )
        RETURNING id INTO v_new_referral_id;

        SELECT m.name, m.phone_number, m.portal_token
          INTO v_mediator_name, v_mediator_phone, v_mediator_portal_token
          FROM public.mediators m
         WHERE m.id = v_scan.mediator_id
           AND m.tenant_id = p_tenant_id;

        INSERT INTO public.group_join_events (
          tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
          joined_at, resolution_outcome, referral_id, active_pending_scans,
          external_event_id, review_status, message_excerpt, raw_payload
        ) VALUES (
          p_tenant_id, 'DIRECT_CHAT', 'DIRECT_CHAT', v_jid, v_phone,
          v_join, 'MATCHED', v_new_referral_id, 1,
          v_ext_id, 'NONE', NULL, '{}'::jsonb
        );

        RETURN jsonb_build_object(
          'outcome', 'MATCHED',
          'channel', 'DIRECT_CHAT',
          'referral_id', v_new_referral_id,
          'scan_id', v_scan.id,
          'mediator_id', v_scan.mediator_id,
          'mediator_name', v_mediator_name,
          'mediator_phone', v_mediator_phone,
          'mediator_portal_token', v_mediator_portal_token,
          'customer_phone_number', v_phone,
          'attribution_delta_seconds', v_delta_seconds,
          'concurrent_pending_scans', 1
        );
      END IF;
    END IF;

    -- A.2 Sin código válido: buscar escaneos DIRECT_CHAT pendientes en ventana
    SELECT COALESCE(array_agg(s.id ORDER BY s.scanned_at DESC, s.id DESC), ARRAY[]::UUID[])
      INTO v_candidate_ids
      FROM public.qr_scans s
     WHERE s.tenant_id = p_tenant_id
       AND s.channel = 'DIRECT_CHAT'
       AND s.status = 'PENDING'
       AND s.expires_at >= v_join
       AND s.scanned_at BETWEEN v_window_start AND v_window_end;

    v_total_candidates := COALESCE(cardinality(v_candidate_ids), 0);

    -- 0 escaneos pendientes -> sin atribuir (no almacenar chats privados ajenos)
    IF v_total_candidates = 0 THEN
      RETURN jsonb_build_object(
        'outcome', 'UNMATCHED_NO_SCAN',
        'channel', 'DIRECT_CHAT'
      );
    END IF;

    v_sanitized_excerpt := public.sanitize_message_excerpt(p_message_excerpt);

    -- Exactamente 1 escaneo pendiente -> candidato PROVISIONAL para revisión del broker
    IF v_total_candidates = 1 THEN
      SELECT s.mediator_id
        INTO v_single_mediator_id
        FROM public.qr_scans s
       WHERE s.id = v_candidate_ids[1]
         AND s.tenant_id = p_tenant_id;

      INSERT INTO public.group_join_events (
        tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
        joined_at, resolution_outcome, active_pending_scans, diagnostic_candidate_ids,
        candidate_scan_id, candidate_mediator_id, review_status,
        external_event_id, message_excerpt, raw_payload
      ) VALUES (
        p_tenant_id, 'DIRECT_CHAT', 'DIRECT_CHAT', v_jid, v_phone,
        v_join, 'PROVISIONAL_SINGLE_SCAN', 1, v_candidate_ids,
        v_candidate_ids[1], v_single_mediator_id, 'PENDING',
        v_ext_id, v_sanitized_excerpt, '{}'::jsonb
      );

      RETURN jsonb_build_object(
        'outcome', 'PROVISIONAL_SINGLE_SCAN',
        'channel', 'DIRECT_CHAT',
        'active_pending_scans', 1,
        'candidate_scan_id', v_candidate_ids[1],
        'candidate_mediator_id', v_single_mediator_id
      );
    END IF;

    -- Múltiples escaneos pendientes -> AMBIGUO para revisión del broker
    INSERT INTO public.group_join_events (
      tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
      joined_at, resolution_outcome, active_pending_scans, diagnostic_candidate_ids,
      candidate_scan_id, candidate_mediator_id, review_status,
      external_event_id, message_excerpt, raw_payload
    ) VALUES (
      p_tenant_id, 'DIRECT_CHAT', 'DIRECT_CHAT', v_jid, v_phone,
      v_join, 'AMBIGUOUS_MULTIPLE_SCANS', v_total_candidates, v_candidate_ids,
      NULL, NULL, 'PENDING',
      v_ext_id, v_sanitized_excerpt, '{}'::jsonb
    );

    RETURN jsonb_build_object(
      'outcome', 'AMBIGUOUS_MULTIPLE_SCANS',
      'channel', 'DIRECT_CHAT',
      'active_pending_scans', v_total_candidates,
      'diagnostic_candidate_ids', to_jsonb(v_candidate_ids)
    );
  END IF;

  -- ============================================================
  -- RAMA B: GROUP (lógica LIFO existente intacta)
  -- ============================================================
  LOOP
    v_attempt := v_attempt + 1;
    EXIT WHEN v_attempt > c_max_claim_attempts;

    SELECT s.id
      INTO v_candidate_id
      FROM public.qr_scans s
     WHERE s.tenant_id = p_tenant_id
       AND s.channel = 'GROUP'
       AND s.status = 'PENDING'
       AND s.expires_at >= v_join
       AND s.scanned_at BETWEEN v_window_start AND v_window_end
     ORDER BY s.scanned_at DESC, s.id DESC
     LIMIT 1;

    EXIT WHEN NOT FOUND;

    UPDATE public.qr_scans q
       SET status = 'MATCHED',
           matched_at = now()
     WHERE q.id = v_candidate_id
       AND q.tenant_id = p_tenant_id
       AND q.status = 'PENDING'
    RETURNING q.id, q.mediator_id, q.scanned_at INTO v_scan;

    IF FOUND THEN
      v_claimed := true;
      EXIT;
    END IF;
  END LOOP;

  IF NOT v_claimed AND v_attempt > c_max_claim_attempts THEN
    RAISE EXCEPTION 'Could not claim a pending scan after % attempts (tenant %, group %)',
      c_max_claim_attempts, p_tenant_id, v_group_id
      USING ERRCODE = '40001';
  END IF;

  IF NOT v_claimed THEN
    INSERT INTO public.group_join_events (
      tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
      joined_at, resolution_outcome, active_pending_scans, external_event_id, raw_payload
    ) VALUES (
      p_tenant_id, 'GROUP', v_group_id, v_jid, v_phone,
      v_join, 'UNMATCHED_NO_SCAN', 0, v_ext_id, COALESCE(p_raw_payload, '{}'::jsonb)
    );

    RETURN jsonb_build_object('outcome', 'UNMATCHED_NO_SCAN', 'channel', 'GROUP');
  END IF;

  SELECT count(*)
    INTO v_other_pending
    FROM public.qr_scans s
   WHERE s.tenant_id = p_tenant_id
     AND s.channel = 'GROUP'
     AND s.status = 'PENDING'
     AND s.expires_at >= v_join
     AND s.scanned_at BETWEEN v_window_start AND v_window_end;

  v_total_candidates := 1 + COALESCE(v_other_pending, 0);
  v_delta_seconds    := GREATEST(0, floor(extract(epoch FROM (v_join - v_scan.scanned_at)))::INTEGER);

  INSERT INTO public.referrals (
    tenant_id, channel, mediator_id, scan_id, customer_phone_number, customer_wa_jid,
    whatsapp_group_id, joined_at, attribution_delta_seconds, concurrent_pending_scans, status
  ) VALUES (
    p_tenant_id, 'GROUP', v_scan.mediator_id, v_scan.id, v_phone, v_jid,
    v_group_id, v_join, v_delta_seconds, v_total_candidates, 'CONFIRMED'
  )
  RETURNING id INTO v_new_referral_id;

  SELECT m.name, m.phone_number, m.portal_token
    INTO v_mediator_name, v_mediator_phone, v_mediator_portal_token
    FROM public.mediators m
   WHERE m.id = v_scan.mediator_id
     AND m.tenant_id = p_tenant_id;

  INSERT INTO public.group_join_events (
    tenant_id, channel, whatsapp_group_id, participant_jid, resolved_phone_number,
    joined_at, resolution_outcome, referral_id, active_pending_scans, external_event_id, raw_payload
  ) VALUES (
    p_tenant_id, 'GROUP', v_group_id, v_jid, v_phone,
    v_join, 'MATCHED', v_new_referral_id, v_total_candidates, v_ext_id, COALESCE(p_raw_payload, '{}'::jsonb)
  );

  RETURN jsonb_build_object(
    'outcome', 'MATCHED',
    'channel', 'GROUP',
    'referral_id', v_new_referral_id,
    'scan_id', v_scan.id,
    'mediator_id', v_scan.mediator_id,
    'mediator_name', v_mediator_name,
    'mediator_phone', v_mediator_phone,
    'mediator_portal_token', v_mediator_portal_token,
    'customer_phone_number', v_phone,
    'attribution_delta_seconds', v_delta_seconds,
    'concurrent_pending_scans', v_total_candidates
  );
END;
$$;

REVOKE ALL ON FUNCTION public.attribute_referral_from_join(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribute_referral_from_join(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

-- ------------------------------------------------------------
-- 9. RPC #4: resolve_direct_chat_review (aprobación o descarte manual por el broker)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_direct_chat_review(
  p_tenant_id   UUID,
  p_event_id    UUID,
  p_action      TEXT,
  p_mediator_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_action                TEXT;
  v_event                 RECORD;
  v_target_mediator_id    UUID;
  v_scan                  RECORD;
  v_existing_ref_id       UUID;
  v_new_referral_id       UUID;
  v_delta_seconds         INTEGER;
  v_mediator_name         TEXT;
  v_mediator_phone        VARCHAR(30);
  v_mediator_portal_token VARCHAR(32);
BEGIN
  v_action := upper(btrim(COALESCE(p_action, '')));
  IF v_action NOT IN ('APPROVE', 'DISMISS') THEN
    RAISE EXCEPTION 'p_action must be APPROVE or DISMISS' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('referral_attribution|' || p_tenant_id::text || '|DIRECT_CHAT', 0)
  );

  SELECT g.*
    INTO v_event
    FROM public.group_join_events g
   WHERE g.id = p_event_id
     AND g.tenant_id = p_tenant_id
     AND g.channel = 'DIRECT_CHAT'
     AND g.review_status = 'PENDING'
     AND g.resolution_outcome IN ('PROVISIONAL_SINGLE_SCAN', 'AMBIGUOUS_MULTIPLE_SCANS')
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'NOT_FOUND_OR_ALREADY_RESOLVED');
  END IF;

  IF v_action = 'DISMISS' THEN
    UPDATE public.group_join_events
       SET review_status = 'DISMISSED'
     WHERE id = v_event.id
       AND tenant_id = p_tenant_id;

    RETURN jsonb_build_object('outcome', 'DISMISSED', 'event_id', v_event.id);
  END IF;

  -- APPROVE
  IF v_event.resolved_phone_number IS NULL OR v_event.resolved_phone_number !~ '^\+[1-9][0-9]{6,19}$' THEN
    RETURN jsonb_build_object('outcome', 'INVALID_CUSTOMER_PHONE');
  END IF;

  -- Verificar duplicado antes de crear referido
  SELECT r.id
    INTO v_existing_ref_id
    FROM public.referrals r
   WHERE r.tenant_id = p_tenant_id
     AND r.whatsapp_group_id = 'DIRECT_CHAT'
     AND (r.customer_phone_number = v_event.resolved_phone_number OR r.customer_wa_jid = v_event.participant_jid)
   LIMIT 1;

  IF v_existing_ref_id IS NOT NULL THEN
    UPDATE public.group_join_events
       SET review_status = 'DISMISSED',
           referral_id = v_existing_ref_id
     WHERE id = v_event.id
       AND tenant_id = p_tenant_id;

    RETURN jsonb_build_object(
      'outcome', 'DUPLICATE_CUSTOMER',
      'existing_referral_id', v_existing_ref_id
    );
  END IF;

  v_target_mediator_id := COALESCE(p_mediator_id, v_event.candidate_mediator_id);
  IF v_target_mediator_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'MEDIATOR_REQUIRED');
  END IF;

  -- Seleccionar el escaneo elegible correspondiente (incluso si expiró mientras esperaba revisión,
  -- siempre que NO haya sido ya consumido por otro referido)
  SELECT s.id, s.mediator_id, s.scanned_at
    INTO v_scan
    FROM public.qr_scans s
   WHERE s.tenant_id = p_tenant_id
     AND s.mediator_id = v_target_mediator_id
     AND s.status IN ('PENDING', 'EXPIRED')
     AND (
       s.id = v_event.candidate_scan_id
       OR (v_event.diagnostic_candidate_ids IS NOT NULL AND s.id = ANY(v_event.diagnostic_candidate_ids))
     )
   ORDER BY (s.id = v_event.candidate_scan_id) DESC, s.scanned_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'NO_AVAILABLE_SCAN_FOR_MEDIATOR');
  END IF;

  UPDATE public.qr_scans
     SET status = 'MATCHED',
         matched_at = now()
   WHERE id = v_scan.id
     AND tenant_id = p_tenant_id;

  v_delta_seconds := GREATEST(0, floor(extract(epoch FROM (v_event.joined_at - v_scan.scanned_at)))::INTEGER);

  INSERT INTO public.referrals (
    tenant_id, channel, mediator_id, scan_id, customer_phone_number, customer_wa_jid,
    whatsapp_group_id, joined_at, attribution_delta_seconds, concurrent_pending_scans, status
  ) VALUES (
    p_tenant_id, 'DIRECT_CHAT', v_scan.mediator_id, v_scan.id,
    v_event.resolved_phone_number, v_event.participant_jid,
    'DIRECT_CHAT', v_event.joined_at, v_delta_seconds,
    GREATEST(1, COALESCE(v_event.active_pending_scans, 1)), 'CONFIRMED'
  )
  RETURNING id INTO v_new_referral_id;

  UPDATE public.group_join_events
     SET review_status = 'APPROVED',
         referral_id = v_new_referral_id,
         candidate_scan_id = v_scan.id,
         candidate_mediator_id = v_scan.mediator_id
   WHERE id = v_event.id
     AND tenant_id = p_tenant_id;

  SELECT m.name, m.phone_number, m.portal_token
    INTO v_mediator_name, v_mediator_phone, v_mediator_portal_token
    FROM public.mediators m
   WHERE m.id = v_scan.mediator_id
     AND m.tenant_id = p_tenant_id;

  RETURN jsonb_build_object(
    'outcome', 'APPROVED',
    'event_id', v_event.id,
    'referral_id', v_new_referral_id,
    'mediator_id', v_scan.mediator_id,
    'mediator_name', v_mediator_name,
    'mediator_phone', v_mediator_phone,
    'mediator_portal_token', v_mediator_portal_token,
    'customer_phone_number', v_event.resolved_phone_number
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_direct_chat_review(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_direct_chat_review(UUID, UUID, TEXT, UUID) TO service_role;

-- ------------------------------------------------------------
-- 10. POSTFLIGHT
-- ------------------------------------------------------------
DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'mediators' AND column_name = 'portal_token' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: mediators.portal_token faltante o nullable';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = 'uq_qr_scans_tenant_pending_ref_code'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta uq_qr_scans_tenant_pending_ref_code';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = 'uq_gje_tenant_channel_external_event'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta uq_gje_tenant_channel_external_event';
  END IF;

  IF to_regprocedure('public.resolve_direct_chat_review(uuid,uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta resolve_direct_chat_review';
  END IF;
END
$postflight$;

COMMIT;
