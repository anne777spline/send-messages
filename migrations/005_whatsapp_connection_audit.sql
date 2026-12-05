-- ============================================================
-- Migración 005: Database-Level Connection State Audit Trail
-- Proyecto: send-messages (Broker Assistant) — Modo Diagnóstico
--
-- Objetivo:
--   Registrar toda escritura (INSERT / UPDATE / DELETE) sobre
--   public.tenant_whatsapp_instances, provenga de Vercel (Next.js),
--   RPCs en Postgres, n8n (HTTP Request directo a PostgREST) o
--   SQL Editor, sin modificar ningún flujo existente y sin poder
--   bloquear jamás una escritura de aplicación (fail-open).
--
-- Seguridad:
--   - Redacta automáticamente headers sensibles (authorization, apikey, cookie).
--   - Bloque EXCEPTION WHEN OTHERS garantiza que cualquier error interno
--     en la auditoría nunca aborte la transacción original.
-- ============================================================

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.tenant_whatsapp_instances') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: falta public.tenant_whatsapp_instances';
  END IF;
END
$preflight$;

-- 1. Tabla de auditoría
CREATE TABLE IF NOT EXISTS public.whatsapp_connection_audit (
  id                        BIGSERIAL PRIMARY KEY,
  recorded_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  txid                      BIGINT NOT NULL DEFAULT txid_current(),
  operation                 TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  tenant_id                 UUID,
  old_status                TEXT,
  new_status                TEXT,
  old_instance_name         TEXT,
  new_instance_name         TEXT,
  old_pending_instance_name TEXT,
  new_pending_instance_name TEXT,
  old_rotation_lock_until   TIMESTAMPTZ,
  new_rotation_lock_until   TIMESTAMPTZ,
  old_qr_present            BOOLEAN,
  new_qr_present            BOOLEAN,
  changed_columns           TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  inferred_writer           TEXT NOT NULL,
  writer_reason             TEXT,
  request_method            TEXT,
  request_path              TEXT,
  request_querystring       TEXT,
  client_info               TEXT,
  user_agent                TEXT,
  forwarded_for             TEXT,
  db_role                   TEXT,
  jwt_role                  TEXT,
  application_name          TEXT,
  redacted_headers          JSONB
);

CREATE INDEX IF NOT EXISTS idx_wa_conn_audit_tenant_time
  ON public.whatsapp_connection_audit (tenant_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_wa_conn_audit_recorded_at
  ON public.whatsapp_connection_audit (recorded_at DESC);

ALTER TABLE public.whatsapp_connection_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.whatsapp_connection_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.whatsapp_connection_audit TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.whatsapp_connection_audit_id_seq TO service_role;

-- 2. Función de trigger (SECURITY DEFINER + fail-open)
CREATE OR REPLACE FUNCTION public.trg_audit_tenant_whatsapp_instances()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_raw_headers_txt TEXT;
  v_headers         JSONB := '{}'::jsonb;
  v_redacted        JSONB := '{}'::jsonb;
  v_method          TEXT;
  v_path            TEXT;
  v_qs              TEXT;
  v_client_info     TEXT;
  v_user_agent      TEXT;
  v_xff             TEXT;
  v_explicit_writer TEXT;
  v_explicit_reason TEXT;
  v_jwt_role        TEXT;
  v_app_name        TEXT;
  v_inferred_writer TEXT;
  v_reason          TEXT;
  v_changed         TEXT[] := ARRAY[]::TEXT[];
  v_old_json        JSONB;
  v_new_json        JSONB;
  v_key             TEXT;
BEGIN
  BEGIN
    -- 2.1 Leer metadatos expuestos por PostgREST (NULL si viene de SQL Editor / psql)
    v_raw_headers_txt := current_setting('request.headers', true);
    IF v_raw_headers_txt IS NOT NULL AND btrim(v_raw_headers_txt) <> '' THEN
      BEGIN
        v_headers := v_raw_headers_txt::jsonb;
      EXCEPTION WHEN OTHERS THEN
        v_headers := jsonb_build_object('_parse_error', left(v_raw_headers_txt, 200));
      END;
    END IF;

    -- Redactar credenciales antes de persistir headers
    v_redacted := v_headers - 'authorization' - 'apikey' - 'cookie' - 'x-webhook-secret';

    v_method          := NULLIF(current_setting('request.method', true), '');
    v_path            := NULLIF(current_setting('request.path', true), '');
    v_qs              := NULLIF(current_setting('request.querystring', true), '');
    v_jwt_role        := NULLIF(current_setting('request.jwt.claim.role', true), '');
    IF v_jwt_role IS NULL THEN
      BEGIN
        v_jwt_role := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
      EXCEPTION WHEN OTHERS THEN
        v_jwt_role := NULL;
      END;
    END IF;
    v_app_name        := NULLIF(current_setting('application_name', true), '');

    v_client_info     := v_headers ->> 'x-client-info';
    v_user_agent      := v_headers ->> 'user-agent';
    v_xff             := v_headers ->> 'x-forwarded-for';
    v_explicit_writer := v_headers ->> 'x-audit-writer';
    v_explicit_reason := v_headers ->> 'x-audit-reason';

    -- 2.2 Detectar exactamente qué columnas cambiaron
    IF TG_OP = 'INSERT' THEN
      v_new_json := to_jsonb(NEW);
      SELECT COALESCE(array_agg(k ORDER BY k), ARRAY[]::TEXT[])
        INTO v_changed
        FROM jsonb_object_keys(v_new_json) AS k
       WHERE v_new_json -> k IS NOT NULL;
    ELSIF TG_OP = 'DELETE' THEN
      v_old_json := to_jsonb(OLD);
      SELECT COALESCE(array_agg(k ORDER BY k), ARRAY[]::TEXT[])
        INTO v_changed
        FROM jsonb_object_keys(v_old_json) AS k;
    ELSE
      v_old_json := to_jsonb(OLD);
      v_new_json := to_jsonb(NEW);
      FOR v_key IN SELECT jsonb_object_keys(v_new_json) ORDER BY 1 LOOP
        IF (v_old_json -> v_key) IS DISTINCT FROM (v_new_json -> v_key) THEN
          v_changed := array_append(v_changed, v_key);
        END IF;
      END LOOP;
    END IF;

    -- 2.3 Clasificación determinista del escritor basada en evidencia HTTP + SQL
    IF v_explicit_writer IS NOT NULL AND btrim(v_explicit_writer) <> '' THEN
      v_inferred_writer := 'explicit:' || left(btrim(v_explicit_writer), 80);
    ELSIF v_method IS NULL AND v_path IS NULL THEN
      v_inferred_writer := 'direct_sql:' || COALESCE(v_app_name, current_user);
    ELSIF v_path IS NOT NULL AND v_path LIKE '%/rpc/%' THEN
      v_inferred_writer :=
        CASE
          WHEN v_client_info ILIKE 'supabase-js%' THEN 'app_rpc:' || regexp_replace(v_path, '^.*/rpc/', '')
          ELSE 'http_rpc:' || regexp_replace(v_path, '^.*/rpc/', '')
        END;
    ELSIF v_client_info ILIKE 'supabase-js%' THEN
      v_inferred_writer := 'app_supabase_js';
    ELSIF COALESCE(v_user_agent, '') ILIKE '%n8n%' OR COALESCE(v_user_agent, '') ILIKE '%axios%' THEN
      IF COALESCE(v_qs, '') LIKE '%instance_name=eq.%' THEN
        v_inferred_writer := 'n8n_patch_by_instance';
      ELSE
        v_inferred_writer := 'axios_or_n8n_http';
      END IF;
    ELSIF COALESCE(v_qs, '') LIKE '%instance_name=eq.%' THEN
      v_inferred_writer := 'http_by_instance_name:' || COALESCE(left(v_user_agent, 40), 'unknown_ua');
    ELSE
      v_inferred_writer := 'http_rest:' || COALESCE(left(v_user_agent, 40), 'unknown_ua');
    END IF;

    -- 2.4 Resumen conciso del motivo / transición
    IF v_explicit_reason IS NOT NULL AND btrim(v_explicit_reason) <> '' THEN
      v_reason := left(btrim(v_explicit_reason), 160);
    ELSIF TG_OP = 'INSERT' THEN
      v_reason := 'insert status=' || COALESCE(NEW.status, 'null') || ' instance=' || COALESCE(NEW.instance_name, 'null');
    ELSIF TG_OP = 'DELETE' THEN
      v_reason := 'delete status=' || COALESCE(OLD.status, 'null') || ' instance=' || COALESCE(OLD.instance_name, 'null');
    ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
      v_reason := 'status:' || COALESCE(OLD.status, 'null') || '->' || COALESCE(NEW.status, 'null');
    ELSIF OLD.instance_name IS DISTINCT FROM NEW.instance_name THEN
      v_reason := 'instance:' || COALESCE(OLD.instance_name, 'null') || '->' || COALESCE(NEW.instance_name, 'null');
    ELSIF (v_old_json ->> 'pending_instance_name') IS DISTINCT FROM (v_new_json ->> 'pending_instance_name') THEN
      v_reason := 'pending:' || COALESCE(v_old_json ->> 'pending_instance_name', 'null') || '->' || COALESCE(v_new_json ->> 'pending_instance_name', 'null');
    ELSIF (v_old_json ->> 'rotation_lock_until') IS DISTINCT FROM (v_new_json ->> 'rotation_lock_until') THEN
      v_reason := 'lock:' || COALESCE(v_old_json ->> 'rotation_lock_until', 'null') || '->' || COALESCE(v_new_json ->> 'rotation_lock_until', 'null');
    ELSE
      v_reason := 'columns:' || array_to_string(v_changed, ',');
    END IF;

    INSERT INTO public.whatsapp_connection_audit (
      operation,
      tenant_id,
      old_status,
      new_status,
      old_instance_name,
      new_instance_name,
      old_pending_instance_name,
      new_pending_instance_name,
      old_rotation_lock_until,
      new_rotation_lock_until,
      old_qr_present,
      new_qr_present,
      changed_columns,
      inferred_writer,
      writer_reason,
      request_method,
      request_path,
      request_querystring,
      client_info,
      user_agent,
      forwarded_for,
      db_role,
      jwt_role,
      application_name,
      redacted_headers
    ) VALUES (
      TG_OP,
      COALESCE(NEW.tenant_id, OLD.tenant_id),
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.status END,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.instance_name END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.instance_name END,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE (to_jsonb(OLD) ->> 'pending_instance_name') END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE (to_jsonb(NEW) ->> 'pending_instance_name') END,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE (to_jsonb(OLD) ->> 'rotation_lock_until')::timestamptz END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE (to_jsonb(NEW) ->> 'rotation_lock_until')::timestamptz END,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE (OLD.qr_code IS NOT NULL) END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE (NEW.qr_code IS NOT NULL) END,
      v_changed,
      v_inferred_writer,
      v_reason,
      v_method,
      v_path,
      v_qs,
      v_client_info,
      v_user_agent,
      v_xff,
      current_user || '/' || session_user,
      v_jwt_role,
      v_app_name,
      v_redacted
    );
  EXCEPTION WHEN OTHERS THEN
    -- Fail-open absoluto: jamás abortar ni bloquear escrituras de producción
    RAISE WARNING '[whatsapp_connection_audit] non-blocking error: %', SQLERRM;
  END;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_audit_tenant_whatsapp_instances() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_whatsapp_connection_audit ON public.tenant_whatsapp_instances;

CREATE TRIGGER trg_whatsapp_connection_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.tenant_whatsapp_instances
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_audit_tenant_whatsapp_instances();

-- 3. RPC de diagnóstico de solo lectura para verificar exactamente qué headers
--    expone PostgREST en este proyecto sin tocar ninguna tabla.
CREATE OR REPLACE FUNCTION public.inspect_postgrest_request_context()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_headers JSONB := '{}'::jsonb;
BEGIN
  BEGIN
    v_headers := COALESCE(NULLIF(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    v_headers := '{}'::jsonb;
  END;

  RETURN jsonb_build_object(
    'request_method', NULLIF(current_setting('request.method', true), ''),
    'request_path', NULLIF(current_setting('request.path', true), ''),
    'request_querystring', NULLIF(current_setting('request.querystring', true), ''),
    'jwt_role', NULLIF(current_setting('request.jwt.claim.role', true), ''),
    'db_current_user', current_user,
    'db_session_user', session_user,
    'application_name', NULLIF(current_setting('application_name', true), ''),
    'client_info', v_headers ->> 'x-client-info',
    'user_agent', v_headers ->> 'user-agent',
    'forwarded_for', v_headers ->> 'x-forwarded-for',
    'redacted_headers', v_headers - 'authorization' - 'apikey' - 'cookie' - 'x-webhook-secret'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.inspect_postgrest_request_context() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inspect_postgrest_request_context() TO service_role;

DO $postflight$
BEGIN
  IF to_regclass('public.whatsapp_connection_audit') IS NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta public.whatsapp_connection_audit';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname = 'trg_whatsapp_connection_audit'
       AND tgrelid = 'public.tenant_whatsapp_instances'::regclass
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta el trigger trg_whatsapp_connection_audit';
  END IF;
END
$postflight$;

COMMIT;
