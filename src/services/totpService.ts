/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Implementación RFC 6238 (TOTP — Google Authenticator / Microsoft Authenticator / Authy)
 * usando únicamente `node:crypto`, sin dependencias externas.
 */

import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Genera un secreto Base32 de 160 bits (32 caracteres), estándar para apps autenticadoras. */
export function generateTotpSecret(bytes = 20): string {
  return base32Encode(crypto.randomBytes(bytes));
}

/** Calcula el código TOTP de 6 dígitos para un instante dado (paso de 30s). */
export function generateTotpCode(secret: string, timestampMs = Date.now(), stepSeconds = 30): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

/** Verifica un código de 6 dígitos permitiendo ±windowSteps intervalos de 30s (por defecto ±30s). */
export function verifyTotpCode(
  secret: string,
  code: string,
  timestampMs = Date.now(),
  windowSteps = 1
): boolean {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode) || !secret) return false;
  const codeBuf = Buffer.from(cleanCode, 'utf-8');
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const candidate = generateTotpCode(secret, timestampMs + delta * 30_000);
    const candBuf = Buffer.from(candidate, 'utf-8');
    if (crypto.timingSafeEqual(codeBuf, candBuf)) {
      return true;
    }
  }
  return false;
}

/** Construye la URI otpauth:// compatible con Google Authenticator, Microsoft Authenticator y Authy. */
export function buildOtpAuthUri(params: {
  secret: string;
  accountName: string;
  issuer?: string;
}): string {
  const issuer = params.issuer || 'CemenQtime';
  const label = encodeURIComponent(`${issuer}:${params.accountName}`);
  const qIssuer = encodeURIComponent(issuer);
  const qSecret = encodeURIComponent(params.secret.replace(/\s+/g, '').toUpperCase());
  return `otpauth://totp/${label}?secret=${qSecret}&issuer=${qIssuer}&algorithm=SHA1&digits=6&period=30`;
}
