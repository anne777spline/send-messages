-- ============================================================
-- Migración 002: Mediator Referral & QR Tracking  (v3.1 — revisada)
-- Proyecto: send-messages (Sixtenet) — Fase 1
--
-- Verificada (solo lectura) contra producción: PostgreSQL 17.11,
-- tenants / tenant_users / tenant_whatsapp_instances con las columnas e
-- índices únicos esperados, roles anon/authenticated/service_role y
-- auth.uid() presentes, y NINGUNO de los objetos nuevos existente.
--
-- Una sola transacción: si falla el preflight, cualquier DDL o el
-- postflight, no queda nada aplicado.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 0. PREFLIGHT: dependencias y compatibilidad con tablas preexistentes
-- ------------------------------------------------------------
DO $preflight$
DECLARE
  r RECORD;
BEGIN
  -- 0.1 Roles y función de auth requeridos por RLS / GRANTs
  FOR r IN SELECT unnest(ARRAY['anon','authenticated','service_role']) AS role_name LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role_name) THEN
      RAISE EXCEPTION 'PREFLIGHT: falta el rol %', r.role_name;
    END IF;
  END LOOP;

  IF to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: falta la función auth.uid()';
  END IF;

  IF to_regprocedure('gen_random_uuid()') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: falta gen_random_uuid()';
  END IF;

  -- 0.2 Tablas/columnas de las que dependemos (migración 001)
  FOR r IN
    SELECT * FROM (VALUES
      ('tenants',                   'id',            'uuid'),
      ('tenant_users',              'tenant_id',     'uuid'),
      ('tenant_users',              'user_id',       'uuid'),
      ('tenant_whatsapp_instances', 'tenant_id',     'uuid'),
      ('tenant_whatsapp_instances', 'instance_name', 'text')
    ) AS v(tbl, col, typ)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = r.tbl
         AND column_name = r.col AND udt_name = r.typ
    ) THEN
      RAISE EXCEPTION 'PREFLIGHT: falta public.%.% (%)', r.tbl, r.col, r.typ;
    END IF;
  END LOOP;

  -- 0.3 tenants.id debe ser PK (destino de las FK)
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
     WHERE i.indrelid = 'public.tenants'::regclass
       AND i.indisprimary AND i.indnatts = 1 AND a.attname = 'id'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT: public.tenants(id) no es PRIMARY KEY';
  END IF;

  -- 0.4 instance_name debe ser único (get_referral_config_by_instance lo asume)
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
     WHERE i.indrelid = 'public.tenant_whatsapp_instances'::regclass
       AND i.indisunique AND i.indnatts = 1 AND a.attname = 'instance_name'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT: public.tenant_whatsapp_instances(instance_name) no tiene índice UNIQUE';
  END IF;

  -- 0.5 Si alguna tabla nueva YA existe, debe tener exactamente las columnas esperadas.
  --     (CREATE TABLE IF NOT EXISTS no valida compatibilidad.)
  FOR r IN
    SELECT e.tbl, e.col, e.typ
      FROM (VALUES
        ('tenant_referral_settings','tenant_id','uuid'),
        ('tenant_referral_settings','whatsapp_group_invite_url','text'),
        ('tenant_referral_settings','whatsapp_group_jid','text'),
        ('tenant_referral_settings','whatsapp_group_name','text'),
        ('tenant_referral_settings','correlation_window_seconds','int4'),
        ('tenant_referral_settings','is_active','bool'),
        ('tenant_referral_settings','created_at','timestamptz'),
        ('tenant_referral_settings','updated_at','timestamptz'),

        ('mediators','id','uuid'),
        ('mediators','tenant_id','uuid'),
        ('mediators','name','text'),
        ('mediators','phone_number','varchar'),
        ('mediators','building_label','text'),
        ('mediators','notes','text'),
        ('mediators','qr_token','varchar'),
        ('mediators','status','text'),
        ('mediators','created_at','timestamptz'),
        ('mediators','updated_at','timestamptz'),

        ('qr_scans','id','uuid'),
        ('qr_scans','tenant_id','uuid'),
        ('qr_scans','mediator_id','uuid'),
        ('qr_scans','scanned_at','timestamptz'),
        ('qr_scans','expires_at','timestamptz'),
        ('qr_scans','status','text'),
        ('qr_scans','matched_at','timestamptz'),
        ('qr_scans','user_agent','text'),

        ('referrals','id','uuid'),
        ('referrals','tenant_id','uuid'),
        ('referrals','mediator_id','uuid'),
        ('referrals','scan_id','uuid'),
        ('referrals','customer_phone_number','varchar'),
        ('referrals','customer_wa_jid','text'),
        ('referrals','whatsapp_group_id','text'),
        ('referrals','joined_at','timestamptz'),
        ('referrals','attribution_delta_seconds','int4'),
        ('referrals','concurrent_pending_scans','int4'),
        ('referrals','status','text'),
        ('referrals','notes','text'),
        ('referrals','created_at','timestamptz'),
        ('referrals','updated_at','timestamptz'),

        ('group_join_events','id','uuid'),
        ('group_join_events','tenant_id','uuid'),
        ('group_join_events','whatsapp_group_id','text'),
        ('group_join_events','participant_jid','text'),
        ('group_join_events','resolved_phone_number','varchar'),
        ('group_join_events','joined_at','timestamptz'),
        ('group_join_events','resolution_outcome','text'),
        ('group_join_events','referral_id','uuid'),
        ('group_join_events','active_pending_scans','int4'),
        ('group_join_events','diagnostic_candidate_ids','_uuid'),
        ('group_join_events','raw_payload','jsonb'),
        ('group_join_events','created_at','timestamptz')
      ) AS e(tbl, col, typ)
     WHERE to_regclass('public.' || e.tbl) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.table_name = e.tbl
            AND c.column_name = e.col AND c.udt_name = e.typ
       )
  LOOP
    RAISE EXCEPTION 'PREFLIGHT: la tabla preexistente public.% es incompatible (falta/difiere columna % de tipo %)',
      r.tbl, r.col, r.typ;
  END LOOP;
END
$preflight$;

-- ------------------------------------------------------------
-- 1. TABLAS
--    Historial: las FK hacia mediators/qr_scans usan NO ACTION
--    (nunca CASCADE). Un mediador con escaneos o referencias NO se
--    puede borrar físicamente: se desactiva (status = 'INACTIVE').
--    Borrar un TENANT completo sí limpia todo (cascada desde tenants;
--    NO ACTION se verifica al final de la sentencia).
-- ------------------------------------------------------------

-- 1.1 Configuración de grupo y ventana por tenant (1:1 con tenants)
CREATE TABLE IF NOT EXISTS public.tenant_referral_settings (
  tenant_id                  UUID PRIMARY KEY,
  whatsapp_group_invite_url  TEXT NOT NULL,
  whatsapp_group_jid         TEXT,
  whatsapp_group_name        TEXT,
  correlation_window_seconds INTEGER NOT NULL DEFAULT 300
                             CONSTRAINT chk_trs_window CHECK (correlation_window_seconds BETWEEN 30 AND 3600),
  is_active                  BOOLEAN NOT NULL DEFAULT true,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_trs_tenant FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
);

-- 1.2 Mediadores (sin cuenta ni login)
CREATE TABLE IF NOT EXISTS public.mediators (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL,
  name           TEXT NOT NULL,
  phone_number   VARCHAR(30) NOT NULL,
  building_label TEXT,
  notes          TEXT,
  qr_token       VARCHAR(32) NOT NULL,
  status         TEXT NOT NULL DEFAULT 'ACTIVE'
                 CONSTRAINT chk_mediators_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_mediators_tenant          FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_mediators_qr_token        UNIQUE (qr_token),
  CONSTRAINT uq_mediators_tenant_phone    UNIQUE (tenant_id, phone_number),
  -- Destino de las FK compuestas (integridad de tenant)
  CONSTRAINT uq_mediators_id_tenant       UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_mediators_tenant_status
  ON public.mediators(tenant_id, status);

-- 1.3 Escaneos de QR (eventos individuales, sin fusión por IP/UA)
CREATE TABLE IF NOT EXISTS public.qr_scans (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL,
  mediator_id UUID NOT NULL,
  scanned_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  status      TEXT NOT NULL DEFAULT 'PENDING'
              CONSTRAINT chk_qr_scans_status
              CHECK (status IN ('PENDING', 'MATCHED', 'EXPIRED', 'INACTIVE_MEDIATOR')),
  matched_at  TIMESTAMPTZ,
  user_agent  TEXT,
  CONSTRAINT fk_qr_scans_tenant FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE,
  CONSTRAINT chk_qr_scans_expiry CHECK (expires_at >= scanned_at),
  -- El mediador debe pertenecer al MISMO tenant. Sin CASCADE: protege el historial.
  CONSTRAINT fk_qr_scans_mediator_same_tenant
    FOREIGN KEY (mediator_id, tenant_id)
    REFERENCES public.mediators (id, tenant_id)
    ON DELETE NO ACTION,
  -- Destino de la FK compuesta de referrals (tenant + mediador + escaneo)
  CONSTRAINT uq_qr_scans_id_tenant_mediator UNIQUE (id, tenant_id, mediator_id)
);
CREATE INDEX IF NOT EXISTS idx_qr_scans_pending_lifo
  ON public.qr_scans(tenant_id, scanned_at DESC, id DESC)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_qr_scans_mediator_scanned
  ON public.qr_scans(mediator_id, scanned_at DESC);

-- 1.4 Referencias confirmadas (solo teléfonos E.164 verificados)
CREATE TABLE IF NOT EXISTS public.referrals (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 UUID NOT NULL,
  mediator_id               UUID NOT NULL,
  scan_id                   UUID NOT NULL,
  customer_phone_number     VARCHAR(30) NOT NULL
                            CONSTRAINT chk_referrals_phone_e164
                            CHECK (customer_phone_number ~ '^\+[1-9][0-9]{6,19}$'),
  customer_wa_jid           TEXT NOT NULL,
  whatsapp_group_id         TEXT NOT NULL,
  joined_at                 TIMESTAMPTZ NOT NULL,
  attribution_delta_seconds INTEGER NOT NULL,
  concurrent_pending_scans  INTEGER NOT NULL DEFAULT 1,
  status                    TEXT NOT NULL DEFAULT 'CONFIRMED'
                            CONSTRAINT chk_referrals_status
                            CHECK (status IN ('CONFIRMED', 'CONTACTED', 'DEAL_CLOSED', 'COMMISSION_PAID')),
  notes                     TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_referrals_tenant              FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_referrals_scan                UNIQUE (scan_id),
  CONSTRAINT uq_referrals_group_phone         UNIQUE (tenant_id, whatsapp_group_id, customer_phone_number),
  CONSTRAINT uq_referrals_group_jid           UNIQUE (tenant_id, whatsapp_group_id, customer_wa_jid),
  -- tenant + mediador + escaneo deben corresponder al MISMO registro de escaneo
  CONSTRAINT fk_referrals_scan_tenant_mediator
    FOREIGN KEY (scan_id, tenant_id, mediator_id)
    REFERENCES public.qr_scans (id, tenant_id, mediator_id)
    ON DELETE NO ACTION,
  -- y el mediador debe pertenecer al mismo tenant (protección explícita adicional)
  CONSTRAINT fk_referrals_mediator_same_tenant
    FOREIGN KEY (mediator_id, tenant_id)
    REFERENCES public.mediators (id, tenant_id)
    ON DELETE NO ACTION
);
CREATE INDEX IF NOT EXISTS idx_referrals_tenant_joined
  ON public.referrals(tenant_id, joined_at DESC);
CREATE INDEX IF NOT EXISTS idx_referrals_mediator_joined
  ON public.referrals(mediator_id, joined_at DESC);

-- 1.5 Bitácora de auditoría e ingresos @lid no resueltos
CREATE TABLE IF NOT EXISTS public.group_join_events (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                UUID NOT NULL,
  whatsapp_group_id        TEXT NOT NULL,
  participant_jid          TEXT NOT NULL,
  resolved_phone_number    VARCHAR(30),
  joined_at                TIMESTAMPTZ NOT NULL,
  resolution_outcome       TEXT NOT NULL
                           CONSTRAINT chk_gje_outcome
                           CHECK (resolution_outcome IN (
                             'MATCHED',
                             'DUPLICATE_CUSTOMER',
                             'UNMATCHED_NO_SCAN',
                             'UNRESOLVED_LID'
                           )),
  referral_id              UUID,
  active_pending_scans     INTEGER NOT NULL DEFAULT 0,
  diagnostic_candidate_ids UUID[],
  raw_payload              JSONB,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_gje_tenant   FOREIGN KEY (tenant_id)   REFERENCES public.tenants(id)   ON DELETE CASCADE,
  CONSTRAINT fk_gje_referral FOREIGN KEY (referral_id) REFERENCES public.referrals(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_group_join_events_tenant_created
  ON public.group_join_events(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_group_join_events_unresolved_lid
  ON public.group_join_events(tenant_id, created_at DESC)
  WHERE resolution_outcome = 'UNRESOLVED_LID';

-- ------------------------------------------------------------
-- 2. PRIVILEGIOS DE TABLA (defensa en profundidad)
--    Supabase concede ALL a anon/authenticated por defecto en tablas
--    nuevas. Aquí se restringe: lectura solo para authenticated (filtrada
--    por RLS); toda escritura únicamente vía service_role en servidor.
-- ------------------------------------------------------------
REVOKE ALL ON public.tenant_referral_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.mediators                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.qr_scans                 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.referrals                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.group_join_events        FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.tenant_referral_settings TO authenticated;
GRANT SELECT ON public.mediators                TO authenticated;
GRANT SELECT ON public.qr_scans                 TO authenticated;
GRANT SELECT ON public.referrals                TO authenticated;
GRANT SELECT ON public.group_join_events        TO authenticated;

GRANT ALL ON public.tenant_referral_settings TO service_role;
GRANT ALL ON public.mediators                TO service_role;
GRANT ALL ON public.qr_scans                 TO service_role;
GRANT ALL ON public.referrals                TO service_role;
GRANT ALL ON public.group_join_events        TO service_role;

-- ------------------------------------------------------------
-- 3. ROW LEVEL SECURITY (5 tablas)
--    Cada política exige que el tenant_id de la fila pertenezca al usuario
--    autenticado: tu.tenant_id = <tabla>.tenant_id AND tu.user_id = auth.uid().
-- ------------------------------------------------------------
ALTER TABLE public.tenant_referral_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mediators                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qr_scans                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_join_events        ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation_select_referral_settings" ON public.tenant_referral_settings;
CREATE POLICY "tenant_isolation_select_referral_settings"
  ON public.tenant_referral_settings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
       WHERE tu.tenant_id = tenant_referral_settings.tenant_id
         AND tu.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "tenant_isolation_select_mediators" ON public.mediators;
CREATE POLICY "tenant_isolation_select_mediators"
  ON public.mediators
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
       WHERE tu.tenant_id = mediators.tenant_id
         AND tu.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "tenant_isolation_select_qr_scans" ON public.qr_scans;
CREATE POLICY "tenant_isolation_select_qr_scans"
  ON public.qr_scans
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
       WHERE tu.tenant_id = qr_scans.tenant_id
         AND tu.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "tenant_isolation_select_referrals" ON public.referrals;
CREATE POLICY "tenant_isolation_select_referrals"
  ON public.referrals
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
       WHERE tu.tenant_id = referrals.tenant_id
         AND tu.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "tenant_isolation_select_group_join_events" ON public.group_join_events;
CREATE POLICY "tenant_isolation_select_group_join_events"
  ON public.group_join_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
       WHERE tu.tenant_id = group_join_events.tenant_id
         AND tu.user_id = (SELECT auth.uid())
    )
  );

-- ------------------------------------------------------------
-- 4. RPC #1: configuración de referidos por instancia
--    Falla de forma explícita si el nombre de instancia es ambiguo
--    (nunca elige un tenant arbitrario). search_path restrictivo;
--    todos los objetos van calificados con "public.".
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_referral_config_by_instance(p_instance_name TEXT)
RETURNS TABLE (
  tenant_id                  UUID,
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
-- 5. RPC #2: atribución LIFO atómica
--
--  Estrategia de concurrencia (revisada):
--   a) Un advisory lock transaccional por (tenant, grupo) serializa TODAS
--      las atribuciones de ese grupo. La clave NO depende del teléfono ni
--      del JID, así que eventos repetidos del mismo participante (con
--      representaciones distintas: '+971..', '971..@s.whatsapp.net',
--      '971..:12@s.whatsapp.net', '..@lid') se procesan siempre en serie.
--   b) Como las atribuciones del grupo van en serie, cada una ve el estado
--      ya confirmado de la anterior: dos clientes distintos que entran a la
--      vez consumen escaneos DISTINTOS (el más reciente disponible para
--      cada uno) y NUNCA se produce un UNMATCHED_NO_SCAN falso por filas
--      bloqueadas. Ya no se usa SKIP LOCKED en la selección.
--   c) El escaneo se reclama con un UPDATE condicional (status = 'PENDING').
--      Si otro proceso ajeno (cron de expiración, API) lo cambió justo antes,
--      el UPDATE no afecta filas y se reintenta con el siguiente candidato.
--      Si se agotan los reintentos se ABORTA con excepción (n8n reintenta);
--      jamás se devuelve un UNMATCHED falso.
--   d) Conteo, reclamo, referencia y auditoría ocurren en la misma
--      transacción: todo o nada.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.attribute_referral_from_join(
  p_tenant_id         UUID,
  p_whatsapp_group_id TEXT,
  p_participant_jid   TEXT,
  p_customer_phone    TEXT,
  p_joined_at         TIMESTAMPTZ,
  p_window_seconds    INTEGER DEFAULT 300,
  p_raw_payload       JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_max_claim_attempts CONSTANT INTEGER := 10;

  v_jid               TEXT;
  v_raw_lid_user      TEXT;
  v_lid_digits        TEXT;
  v_phone             TEXT;
  v_phone_digits      TEXT;
  v_window            INTEGER;
  v_join              TIMESTAMPTZ;
  v_window_start      TIMESTAMPTZ;
  v_window_end        TIMESTAMPTZ;
  v_existing_ref_id   UUID;
  v_candidate_id      UUID;
  v_scan              RECORD;
  v_claimed           BOOLEAN := false;
  v_attempt           INTEGER := 0;
  v_other_pending     INTEGER := 0;
  v_total_candidates  INTEGER := 0;
  v_candidate_ids     UUID[];
  v_new_referral_id   UUID;
  v_mediator_name     TEXT;
  v_delta_seconds     INTEGER;
BEGIN
  -- Validación de argumentos
  IF p_tenant_id IS NULL
     OR p_whatsapp_group_id IS NULL OR btrim(p_whatsapp_group_id) = ''
     OR p_participant_jid   IS NULL OR btrim(p_participant_jid)   = '' THEN
    RAISE EXCEPTION 'p_tenant_id, p_whatsapp_group_id and p_participant_jid are required'
      USING ERRCODE = '22023';
  END IF;

  -- Normalización: JID en minúsculas y sin sufijo de sub-agente/dispositivo (".1:2@" o ":2@")
  v_jid := regexp_replace(lower(btrim(p_participant_jid)), '(\.[0-9]+)?(:[0-9]+)?@', '@');

  -- Teléfono: si el JID es @s.whatsapp.net, el teléfono se deriva de él
  -- (fuente autoritativa de WhatsApp). Un @lid JAMÁS aporta teléfono propio.
  IF v_jid ~ '^[0-9]{7,20}@s\.whatsapp\.net$' THEN
    v_phone := '+' || split_part(v_jid, '@', 1);
  ELSE
    -- Normalizar variantes de entrada en p_customer_phone (espacios, guiones, prefijo 00)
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

    -- Protección estricta contra teléfonos fabricados a partir de un @lid
    -- (incluye JIDs con sufijo de dispositivo p. ej. 18340000005:2@lid, ceros iniciales y variantes normalizadas)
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

  -- Ventana: máximo 3600 s y mínimo 30 s se imponen AQUÍ, no solo en la tabla
  v_window       := LEAST(GREATEST(COALESCE(p_window_seconds, 300), 30), 3600);
  v_join         := LEAST(COALESCE(p_joined_at, now()), now() + interval '5 seconds');
  v_window_start := v_join - make_interval(secs => v_window);
  v_window_end   := v_join + interval '5 seconds';

  -- (a) Serializa todas las atribuciones de este tenant + grupo
  PERFORM pg_advisory_xact_lock(
    hashtextextended('referral_attribution|' || p_tenant_id::text || '|' || p_whatsapp_group_id, 0)
  );

  -- Expiración perezosa (orden fijo + SKIP LOCKED: sin deadlocks con el cron)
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

  -- @lid / teléfono no verificable: no inventar, no consumir escaneo
  IF v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{6,19}$' THEN
    SELECT COALESCE(array_agg(s.id ORDER BY s.scanned_at DESC, s.id DESC), ARRAY[]::UUID[])
      INTO v_candidate_ids
      FROM public.qr_scans s
     WHERE s.tenant_id = p_tenant_id
       AND s.status = 'PENDING'
       AND s.expires_at >= v_join
       AND s.scanned_at BETWEEN v_window_start AND v_window_end;

    INSERT INTO public.group_join_events (
      tenant_id, whatsapp_group_id, participant_jid, resolved_phone_number,
      joined_at, resolution_outcome, active_pending_scans, diagnostic_candidate_ids, raw_payload
    ) VALUES (
      p_tenant_id, p_whatsapp_group_id, v_jid, NULL,
      v_join, 'UNRESOLVED_LID', COALESCE(cardinality(v_candidate_ids), 0), v_candidate_ids, p_raw_payload
    );

    RETURN jsonb_build_object(
      'outcome', 'UNRESOLVED_LID',
      'active_pending_scans', COALESCE(cardinality(v_candidate_ids), 0),
      'diagnostic_candidate_ids', to_jsonb(v_candidate_ids)
    );
  END IF;

  -- Cliente ya referido en este grupo: no consume ningún escaneo
  SELECT r.id
    INTO v_existing_ref_id
    FROM public.referrals r
   WHERE r.tenant_id = p_tenant_id
     AND r.whatsapp_group_id = p_whatsapp_group_id
     AND (r.customer_phone_number = v_phone OR r.customer_wa_jid = v_jid)
   LIMIT 1;

  IF v_existing_ref_id IS NOT NULL THEN
    INSERT INTO public.group_join_events (
      tenant_id, whatsapp_group_id, participant_jid, resolved_phone_number,
      joined_at, resolution_outcome, referral_id, raw_payload
    ) VALUES (
      p_tenant_id, p_whatsapp_group_id, v_jid, v_phone,
      v_join, 'DUPLICATE_CUSTOMER', v_existing_ref_id, p_raw_payload
    );

    RETURN jsonb_build_object(
      'outcome', 'DUPLICATE_CUSTOMER',
      'existing_referral_id', v_existing_ref_id
    );
  END IF;

  -- (c) Reclamo LIFO: elegir el escaneo PENDING más reciente y reclamarlo con
  --     un UPDATE condicional. Reintenta si un proceso ajeno lo cambió.
  LOOP
    v_attempt := v_attempt + 1;
    EXIT WHEN v_attempt > c_max_claim_attempts;

    SELECT s.id
      INTO v_candidate_id
      FROM public.qr_scans s
     WHERE s.tenant_id = p_tenant_id
       AND s.status = 'PENDING'
       AND s.expires_at >= v_join
       AND s.scanned_at BETWEEN v_window_start AND v_window_end
     ORDER BY s.scanned_at DESC, s.id DESC
     LIMIT 1;

    EXIT WHEN NOT FOUND;   -- no hay candidatos elegibles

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
    -- Había candidatos pero no se pudo reclamar ninguno: abortar, nunca UNMATCHED falso
    RAISE EXCEPTION 'Could not claim a pending scan after % attempts (tenant %, group %)',
      c_max_claim_attempts, p_tenant_id, p_whatsapp_group_id
      USING ERRCODE = '40001';
  END IF;

  IF NOT v_claimed THEN
    INSERT INTO public.group_join_events (
      tenant_id, whatsapp_group_id, participant_jid, resolved_phone_number,
      joined_at, resolution_outcome, active_pending_scans, raw_payload
    ) VALUES (
      p_tenant_id, p_whatsapp_group_id, v_jid, v_phone,
      v_join, 'UNMATCHED_NO_SCAN', 0, p_raw_payload
    );

    RETURN jsonb_build_object('outcome', 'UNMATCHED_NO_SCAN');
  END IF;

  -- Candidatos restantes (diagnóstico de solapamiento), misma transacción
  SELECT count(*)
    INTO v_other_pending
    FROM public.qr_scans s
   WHERE s.tenant_id = p_tenant_id
     AND s.status = 'PENDING'
     AND s.expires_at >= v_join
     AND s.scanned_at BETWEEN v_window_start AND v_window_end;

  v_total_candidates := 1 + COALESCE(v_other_pending, 0);
  v_delta_seconds    := GREATEST(0, floor(extract(epoch FROM (v_join - v_scan.scanned_at)))::INTEGER);

  -- Crear referencia. Las FK compuestas garantizan tenant + mediador + escaneo coherentes;
  -- UNIQUE(scan_id) y UNIQUE(phone/jid) son la última barrera.
  INSERT INTO public.referrals (
    tenant_id, mediator_id, scan_id, customer_phone_number, customer_wa_jid,
    whatsapp_group_id, joined_at, attribution_delta_seconds, concurrent_pending_scans, status
  ) VALUES (
    p_tenant_id, v_scan.mediator_id, v_scan.id, v_phone, v_jid,
    p_whatsapp_group_id, v_join, v_delta_seconds, v_total_candidates, 'CONFIRMED'
  )
  RETURNING id INTO v_new_referral_id;

  SELECT m.name
    INTO v_mediator_name
    FROM public.mediators m
   WHERE m.id = v_scan.mediator_id
     AND m.tenant_id = p_tenant_id;

  INSERT INTO public.group_join_events (
    tenant_id, whatsapp_group_id, participant_jid, resolved_phone_number,
    joined_at, resolution_outcome, referral_id, active_pending_scans, raw_payload
  ) VALUES (
    p_tenant_id, p_whatsapp_group_id, v_jid, v_phone,
    v_join, 'MATCHED', v_new_referral_id, v_total_candidates, p_raw_payload
  );

  RETURN jsonb_build_object(
    'outcome', 'MATCHED',
    'referral_id', v_new_referral_id,
    'scan_id', v_scan.id,
    'mediator_id', v_scan.mediator_id,
    'mediator_name', v_mediator_name,
    'customer_phone_number', v_phone,
    'attribution_delta_seconds', v_delta_seconds,
    'concurrent_pending_scans', v_total_candidates
  );
END;
$$;

REVOKE ALL ON FUNCTION public.attribute_referral_from_join(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribute_referral_from_join(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB)
  TO service_role;

-- ------------------------------------------------------------
-- 6. RPC #3: expiración periódica de escaneos
--    Orden fijo + SKIP LOCKED: no compite ni genera deadlocks con la
--    atribución (las filas saltadas se expiran en la siguiente corrida).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.expire_stale_qr_scans()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_expired_count INTEGER;
BEGIN
  UPDATE public.qr_scans q
     SET status = 'EXPIRED'
   WHERE q.id IN (
     SELECT s.id
       FROM public.qr_scans s
      WHERE s.status = 'PENDING'
        AND s.expires_at < now()
      ORDER BY s.id
      FOR UPDATE SKIP LOCKED
   );
  GET DIAGNOSTICS v_expired_count = ROW_COUNT;
  RETURN v_expired_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_qr_scans() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_qr_scans() TO service_role;

-- ------------------------------------------------------------
-- 7. POSTFLIGHT: verificación exhaustiva de constraints, FKs, RLS y RPCs
-- ------------------------------------------------------------
DO $postflight$
DECLARE
  r RECORD;
  v_fn TEXT;
BEGIN
  -- 7.1 Todas las constraints críticas (FK, UNIQUE, CHECK) en las 5 tablas
  FOR r IN
    SELECT * FROM (VALUES
      -- tenant_referral_settings
      ('public.tenant_referral_settings', 'fk_trs_tenant',                    'f'),
      ('public.tenant_referral_settings', 'chk_trs_window',                   'c'),
      -- mediators
      ('public.mediators',                'fk_mediators_tenant',              'f'),
      ('public.mediators',                'chk_mediators_status',             'c'),
      ('public.mediators',                'uq_mediators_qr_token',            'u'),
      ('public.mediators',                'uq_mediators_tenant_phone',        'u'),
      ('public.mediators',                'uq_mediators_id_tenant',           'u'),
      -- qr_scans
      ('public.qr_scans',                 'fk_qr_scans_tenant',               'f'),
      ('public.qr_scans',                 'fk_qr_scans_mediator_same_tenant', 'f'),
      ('public.qr_scans',                 'chk_qr_scans_status',              'c'),
      ('public.qr_scans',                 'chk_qr_scans_expiry',              'c'),
      ('public.qr_scans',                 'uq_qr_scans_id_tenant_mediator',   'u'),
      -- referrals
      ('public.referrals',                'fk_referrals_tenant',              'f'),
      ('public.referrals',                'fk_referrals_scan_tenant_mediator','f'),
      ('public.referrals',                'fk_referrals_mediator_same_tenant','f'),
      ('public.referrals',                'chk_referrals_phone_e164',         'c'),
      ('public.referrals',                'chk_referrals_status',             'c'),
      ('public.referrals',                'uq_referrals_scan',                'u'),
      ('public.referrals',                'uq_referrals_group_phone',         'u'),
      ('public.referrals',                'uq_referrals_group_jid',           'u'),
      -- group_join_events
      ('public.group_join_events',        'fk_gje_tenant',                    'f'),
      ('public.group_join_events',        'fk_gje_referral',                  'f'),
      ('public.group_join_events',        'chk_gje_outcome',                  'c')
    ) AS v(tbl, con, ctype)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = r.tbl::regclass
         AND conname  = r.con
         AND contype  = r.ctype
    ) THEN
      RAISE EXCEPTION 'POSTFLIGHT: falta la constraint % (tipo %) en %', r.con, r.ctype, r.tbl;
    END IF;
  END LOOP;

  -- 7.2 Políticas ON DELETE exactas en todas las FKs:
  --     'a' = NO ACTION (preservación histórica), 'c' = CASCADE (tenant), 'n' = SET NULL (auditoría)
  FOR r IN
    SELECT * FROM (VALUES
      ('fk_qr_scans_mediator_same_tenant',  'a'),
      ('fk_referrals_scan_tenant_mediator', 'a'),
      ('fk_referrals_mediator_same_tenant', 'a'),
      ('fk_trs_tenant',                     'c'),
      ('fk_mediators_tenant',               'c'),
      ('fk_qr_scans_tenant',                'c'),
      ('fk_referrals_tenant',               'c'),
      ('fk_gje_tenant',                     'c'),
      ('fk_gje_referral',                   'n')
    ) AS v(con, deltype)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conname = r.con AND confdeltype = r.deltype
    ) THEN
      RAISE EXCEPTION 'POSTFLIGHT: FK % no tiene confdeltype=%', r.con, r.deltype;
    END IF;
  END LOOP;

  -- 7.3 RLS activo y exactamente 1 política por tabla
  FOR r IN
    SELECT unnest(ARRAY['tenant_referral_settings','mediators','qr_scans','referrals','group_join_events']) AS t
  LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || r.t)::regclass) THEN
      RAISE EXCEPTION 'POSTFLIGHT: RLS desactivado en %', r.t;
    END IF;
    IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = r.t) <> 1 THEN
      RAISE EXCEPTION 'POSTFLIGHT: % debe tener exactamente 1 política', r.t;
    END IF;
    IF has_table_privilege('anon', ('public.' || r.t)::regclass, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('authenticated', ('public.' || r.t)::regclass, 'INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'POSTFLIGHT: privilegios de tabla excesivos en %', r.t;
    END IF;
  END LOOP;

  -- 7.4 Funciones: SECURITY DEFINER, search_path fijo, EXECUTE solo service_role
  FOR v_fn IN
    SELECT unnest(ARRAY[
      'public.get_referral_config_by_instance(text)',
      'public.attribute_referral_from_join(uuid,text,text,text,timestamptz,integer,jsonb)',
      'public.expire_stale_qr_scans()'
    ])
  LOOP
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_fn::regprocedure) THEN
      RAISE EXCEPTION 'POSTFLIGHT: % no es SECURITY DEFINER', v_fn;
    END IF;
    IF NOT (SELECT coalesce(proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog, pg_temp']
              FROM pg_proc WHERE oid = v_fn::regprocedure) THEN
      RAISE EXCEPTION 'POSTFLIGHT: % no tiene search_path restrictivo', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn::regprocedure, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn::regprocedure, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_fn::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'POSTFLIGHT: privilegios EXECUTE incorrectos en %', v_fn;
    END IF;
  END LOOP;
END
$postflight$;

COMMIT;
