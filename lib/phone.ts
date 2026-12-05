/**
 * Utilidades compartidas de teléfono (E.164).
 *
 * La lógica de `normalizePhoneE164` es equivalente a `cleanUniversalPhone`
 * de app/api/import/route.ts. Se deja duplicada a propósito en la Fase 1 para
 * no tocar el flujo de importación existente; se podrá migrar después.
 */

const E164_REGEX = /^\+[1-9][0-9]{6,19}$/;

/** Valida un teléfono ya normalizado en formato E.164 (+<digits>). */
export function isValidE164(phone: string | null | undefined): phone is string {
  return typeof phone === 'string' && E164_REGEX.test(phone);
}

/**
 * Normaliza un teléfono libre a E.164 (+<digits>).
 * Devuelve null si no se puede normalizar de forma confiable.
 *
 * @param rawPhone        Texto original (puede incluir espacios, guiones, 00, +, 0 local).
 * @param defaultDialCode Código de país por defecto para números locales (ej. '971').
 */
export function normalizePhoneE164(
  rawPhone: string | null | undefined,
  defaultDialCode: string = '971'
): string | null {
  if (!rawPhone) return null;
  let str = String(rawPhone).trim();
  if (!str) return null;

  const lower = str.toLowerCase();
  if (['null', 'undefined', 'n/a', 'none', '-'].includes(lower)) return null;

  // Notación científica exportada desde Excel (9.71501E+11)
  if (/^\d+\.\d+e\+\d+$/i.test(str)) {
    const num = Number(str);
    if (!isNaN(num)) str = String(Math.round(num));
  }

  const hadPlus = str.startsWith('+');
  let digits = str.replace(/\D/g, '');
  if (!digits || digits.length < 6) return null;

  const dialCode = String(defaultDialCode || '').replace(/\D/g, '');

  let result: string;
  if (digits.startsWith('00')) {
    result = '+' + digits.slice(2);
  } else if (hadPlus) {
    if (digits.startsWith('0') && dialCode) digits = dialCode + digits.slice(1);
    result = '+' + digits;
  } else if (digits.startsWith('0') && dialCode) {
    result = '+' + dialCode + digits.slice(1);
  } else if (dialCode && !digits.startsWith(dialCode) && digits.length <= 10) {
    result = '+' + dialCode + digits;
  } else {
    result = '+' + digits;
  }

  return isValidE164(result) ? result : null;
}

/**
 * Extrae un teléfono E.164 desde un JID de WhatsApp.
 * SOLO acepta '@s.whatsapp.net'. Para '@lid' (o cualquier otro dominio)
 * devuelve null: los dígitos de un @lid NO son un teléfono.
 */
export function phoneFromWhatsAppJid(jid: string | null | undefined): string | null {
  if (!jid || typeof jid !== 'string') return null;
  const [user, domain] = jid.split('@');
  if (domain !== 's.whatsapp.net') return null;
  // Quita sufijo de dispositivo ('5511...:12')
  const digits = user.split(':')[0].replace(/\D/g, '');
  const candidate = '+' + digits;
  return isValidE164(candidate) ? candidate : null;
}

/**
 * Enmascara un teléfono E.164 para proteger la cartera del broker en el portal
 * y notificaciones del mediador (ej. '+971588559533' -> '+971 58 *** 9533').
 */
export function maskPhoneNumber(phone: string | null | undefined): string {
  if (!phone || typeof phone !== 'string') return '***';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '***';
  const last4 = digits.slice(-4);
  if (digits.length >= 10) {
    const cc = digits.slice(0, 3);
    const mid = digits.slice(3, 5);
    return `+${cc} ${mid} *** ${last4}`;
  }
  const prefix = digits.slice(0, 2);
  return `+${prefix} *** ${last4}`;
}
