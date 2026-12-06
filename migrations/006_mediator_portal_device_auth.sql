-- ============================================================
-- Migración 006: Mediator Portal One-Time Activation & Browser Session Binding
-- Proyecto: send-messages (Broker Assistant)
--
-- Objetivo:
--   - Almacenar únicamente hash + salt del código de activación de un solo uso
--     y el hash SHA-256 de la sesión HttpOnly vinculada al navegador/PWA.
--   - Ejecutar de forma atómica (FOR UPDATE) la validación de hash sin cambios,
--     expiración, conteo/bloqueo de intentos fallidos y consumo único del código.
-- ============================================================

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.mediators') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: falta public.mediators (aplica migraciones 002 y 003 primero)';
  END IF;
END
$preflight$;

-- 1. Columnas de activación y sesión privada en public.mediators
ALTER TABLE public.mediators
  ADD COLUMN IF NOT EXISTS activation_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS activation_code_salt TEXT,
  ADD COLUMN IF NOT EXISTS activation_code_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS activation_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS activation_locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS portal_session_hash TEXT,
  ADD COLUMN IF NOT EXISTS portal_activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS portal_last_seen_at TIMESTAMPTZ;

ALTER TABLE public.mediators
  DROP CONSTRAINT IF EXISTS chk_mediators_activation_attempts_nonneg,
  ADD CONSTRAINT chk_mediators_activation_attempts_nonneg
    CHECK (activation_attempts >= 0);

-- 2. RPC atómica para consumir código o contabilizar intento fallido
--    La verificación criptográfica scrypt ocurre en Node.js; esta función
--    garantiza bajo bloqueo de fila (FOR UPDATE) que:
--      a) el mediador no haya sido activado ya en otro navegador,
--      b) no esté en ventana de bloqueo por fuerza bruta,
--      c) el hash almacenado siga siendo exactamente el mismo que verificó Node.js,
--      d) el código no haya expirado,
--      e) en fallo: incrementa intentos y al 5.º intento destruye el código y bloquea 15 min,
--      f) en éxito: consume el código de un solo uso y persiste portal_session_hash.
CREATE OR REPLACE FUNCTION public.finalize_mediator_portal_activation(
  p_mediator_id        UUID,
  p_expected_code_hash TEXT,
  p_is_valid           BOOLEAN,
  p_new_session_hash   TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_max_attempts CONSTANT INTEGER := 5;
  v_now          TIMESTAMPTZ := now();
  v_med          RECORD;
  v_next_att     INTEGER;
  v_lock_until   TIMESTAMPTZ;
BEGIN
  IF p_mediator_id IS NULL OR p_expected_code_hash IS NULL OR btrim(p_expected_code_hash) = '' THEN
    RAISE EXCEPTION 'p_mediator_id and p_expected_code_hash are required' USING ERRCODE = '22023';
  END IF;

  IF p_is_valid IS TRUE AND (p_new_session_hash IS NULL OR char_length(btrim(p_new_session_hash)) < 32) THEN
    RAISE EXCEPTION 'p_new_session_hash is required when p_is_valid is true' USING ERRCODE = '22023';
  END IF;

  SELECT m.id,
         m.portal_session_hash,
         m.activation_code_hash,
         m.activation_code_expires_at,
         m.activation_attempts,
         m.activation_locked_until
    INTO v_med
    FROM public.mediators m
   WHERE m.id = p_mediator_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'NOT_FOUND');
  END IF;

  -- (a) Si ya está activado, jamás sobrescribir la sesión existente
  IF v_med.portal_session_hash IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'ALREADY_ACTIVATED');
  END IF;

  -- (b) Bloqueo temporal activo por intentos fallidos previos
  IF v_med.activation_locked_until IS NOT NULL AND v_med.activation_locked_until > v_now THEN
    RETURN jsonb_build_object(
      'outcome', 'LOCKED',
      'locked_until', v_med.activation_locked_until
    );
  END IF;

  -- (c) Concurrencia optimista: el código pudo haberse rotado o consumido en paralelo
  IF v_med.activation_code_hash IS NULL OR v_med.activation_code_hash IS DISTINCT FROM p_expected_code_hash THEN
    RETURN jsonb_build_object('outcome', 'CODE_CHANGED_OR_MISSING');
  END IF;

  -- (d) Expiración estricta
  IF v_med.activation_code_expires_at IS NULL OR v_med.activation_code_expires_at <= v_now THEN
    UPDATE public.mediators
       SET activation_code_hash = NULL,
           activation_code_salt = NULL,
           activation_code_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_med.id;

    RETURN jsonb_build_object('outcome', 'CODE_EXPIRED');
  END IF;

  -- (e) Código incorrecto: incrementar contador y quemar código al llegar al máximo
  IF p_is_valid IS NOT TRUE THEN
    v_next_att := COALESCE(v_med.activation_attempts, 0) + 1;

    IF v_next_att >= c_max_attempts THEN
      v_lock_until := v_now + interval '15 minutes';
      UPDATE public.mediators
         SET activation_attempts = v_next_att,
             activation_locked_until = v_lock_until,
             activation_code_hash = NULL,
             activation_code_salt = NULL,
             activation_code_expires_at = NULL,
             updated_at = v_now
       WHERE id = v_med.id;

      RETURN jsonb_build_object(
        'outcome', 'LOCKED_MAX_ATTEMPTS',
        'locked_until', v_lock_until
      );
    END IF;

    UPDATE public.mediators
       SET activation_attempts = v_next_att,
           updated_at = v_now
     WHERE id = v_med.id;

    RETURN jsonb_build_object(
      'outcome', 'INVALID_CODE',
      'remaining_attempts', c_max_attempts - v_next_att
    );
  END IF;

  -- (f) Código válido: consumir código de un solo uso y vincular sesión HttpOnly
  UPDATE public.mediators
     SET portal_session_hash = p_new_session_hash,
         portal_activated_at = v_now,
         portal_last_seen_at = v_now,
         activation_code_hash = NULL,
         activation_code_salt = NULL,
         activation_code_expires_at = NULL,
         activation_attempts = 0,
         activation_locked_until = NULL,
         updated_at = v_now
   WHERE id = v_med.id;

  RETURN jsonb_build_object(
    'outcome', 'ACTIVATED',
    'activated_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_mediator_portal_activation(UUID, TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_mediator_portal_activation(UUID, TEXT, BOOLEAN, TEXT)
  TO service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'mediators' AND column_name = 'portal_session_hash'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta mediators.portal_session_hash';
  END IF;

  IF to_regprocedure('public.finalize_mediator_portal_activation(uuid,text,boolean,text)') IS NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT: falta finalize_mediator_portal_activation';
  END IF;
END
$postflight$;

COMMIT;
