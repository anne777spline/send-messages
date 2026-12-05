-- ============================================================
-- Migración 004: WhatsApp Instance Lifecycle, Safe Rotation &
--                Tenant-Level Concurrency Lock
-- Proyecto: send-messages (Broker Assistant)
--
-- 100% aditiva y compatible hacia atrás. Una sola transacción.
-- ============================================================

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.tenant_whatsapp_instances') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: falta public.tenant_whatsapp_instances';
  END IF;
END
$preflight$;

-- 1. Columnas aditivas para rotación segura y lock por tenant
ALTER TABLE public.tenant_whatsapp_instances
  ADD COLUMN IF NOT EXISTS pending_instance_name TEXT,
  ADD COLUMN IF NOT EXISTS rotation_lock_until TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS uq_twi_pending_instance_name
  ON public.tenant_whatsapp_instances(pending_instance_name)
  WHERE pending_instance_name IS NOT NULL;

-- 2. Lock atómico por tenant con lease (evita rotaciones simultáneas)
CREATE OR REPLACE FUNCTION public.acquire_whatsapp_instance_lock(
  p_tenant_id     UUID,
  p_lease_seconds INTEGER DEFAULT 30
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_lease INTEGER;
  v_now   TIMESTAMPTZ := now();
  v_lock  TIMESTAMPTZ;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'p_tenant_id is required' USING ERRCODE = '22023';
  END IF;

  v_lease := LEAST(GREATEST(COALESCE(p_lease_seconds, 30), 5), 120);

  PERFORM pg_advisory_xact_lock(
    hashtextextended('wa_instance_lock|' || p_tenant_id::text, 0)
  );

  SELECT rotation_lock_until
    INTO v_lock
    FROM public.tenant_whatsapp_instances
   WHERE tenant_id = p_tenant_id
   FOR UPDATE;

  -- Si aún no existe fila para este tenant, el advisory lock ya serializó la transacción
  IF NOT FOUND THEN
    RETURN true;
  END IF;

  IF v_lock IS NOT NULL AND v_lock > v_now THEN
    RETURN false;
  END IF;

  UPDATE public.tenant_whatsapp_instances
     SET rotation_lock_until = v_now + make_interval(secs => v_lease)
   WHERE tenant_id = p_tenant_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_whatsapp_instance_lock(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_whatsapp_instance_lock(UUID, INTEGER) TO service_role;

-- 3. Liberación explícita del lock por tenant
CREATE OR REPLACE FUNCTION public.release_whatsapp_instance_lock(
  p_tenant_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.tenant_whatsapp_instances
     SET rotation_lock_until = NULL
   WHERE tenant_id = p_tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION public.release_whatsapp_instance_lock(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_instance_lock(UUID) TO service_role;

-- 4. Promoción atómica de pending_instance_name -> instance_name
--    Solo se invoca cuando la instancia de reemplazo está verificada como operativa.
CREATE OR REPLACE FUNCTION public.promote_pending_whatsapp_instance(
  p_tenant_id             UUID,
  p_pending_instance_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row RECORD;
BEGIN
  IF p_tenant_id IS NULL OR p_pending_instance_name IS NULL OR btrim(p_pending_instance_name) = '' THEN
    RAISE EXCEPTION 'p_tenant_id and p_pending_instance_name are required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('wa_instance_lock|' || p_tenant_id::text, 0)
  );

  SELECT instance_name, pending_instance_name
    INTO v_row
    FROM public.tenant_whatsapp_instances
   WHERE tenant_id = p_tenant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('promoted', false, 'reason', 'not_found');
  END IF;

  IF v_row.pending_instance_name IS DISTINCT FROM p_pending_instance_name THEN
    RETURN jsonb_build_object('promoted', false, 'reason', 'mismatch');
  END IF;

  UPDATE public.tenant_whatsapp_instances
     SET instance_name = p_pending_instance_name,
         pending_instance_name = NULL,
         status = 'connected',
         connected_at = now(),
         last_checked_at = now(),
         qr_code = NULL,
         qr_expires_at = NULL,
         rotation_lock_until = NULL,
         updated_at = now()
   WHERE tenant_id = p_tenant_id;

  RETURN jsonb_build_object(
    'promoted', true,
    'previous_instance_name', v_row.instance_name,
    'active_instance_name', p_pending_instance_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.promote_pending_whatsapp_instance(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_pending_whatsapp_instance(UUID, TEXT) TO service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'tenant_whatsapp_instances'
       AND column_name = 'pending_instance_name'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta pending_instance_name';
  END IF;

  IF to_regprocedure('public.acquire_whatsapp_instance_lock(uuid,integer)') IS NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta acquire_whatsapp_instance_lock';
  END IF;

  IF to_regprocedure('public.promote_pending_whatsapp_instance(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta promote_pending_whatsapp_instance';
  END IF;
END
$postflight$;

COMMIT;
