/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Check, Copy, Mail, ShieldCheck, Smartphone } from 'lucide-react';
import type { PortalUser } from '../../types/portal';

interface AccountTwoFactorCardProps {
  currentUser: PortalUser;
  onUserUpdated: (updated: PortalUser) => void;
}

export const AccountTwoFactorCard: React.FC<AccountTwoFactorCardProps> = ({
  currentUser,
  onUserUpdated,
}) => {
  const [setupMethod, setSetupMethod] = useState<'totp' | 'email' | null>(null);
  const [secret, setSecret] = useState('');
  const [otpauthUri, setOtpauthUri] = useState('');
  const [code, setCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [showDisable, setShowDisable] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const startSetup = async (method: 'totp' | 'email') => {
    setBusy(true);
    setFeedback(null);
    setCode('');
    try {
      const res = await fetch('/api/auth/2fa/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo iniciar la configuración 2FA.');
      }
      setSetupMethod(method);
      setSecret(data.secret || '');
      setOtpauthUri(data.otpauthUri || '');
      if (data.message) setFeedback({ type: 'ok', text: data.message });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Error iniciando 2FA.' });
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/auth/2fa/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.user) {
        throw new Error(data?.error || 'Código incorrecto.');
      }
      onUserUpdated(data.user);
      setSetupMethod(null);
      setSecret('');
      setOtpauthUri('');
      setCode('');
      setFeedback({ type: 'ok', text: 'Autenticación de 2 factores activada correctamente.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Error confirmando 2FA.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: disablePassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.user) {
        throw new Error(data?.error || 'No se pudo desactivar 2FA.');
      }
      onUserUpdated(data.user);
      setShowDisable(false);
      setDisablePassword('');
      setFeedback({ type: 'ok', text: '2FA desactivado en tu cuenta.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Error desactivando 2FA.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#A9DFD8]/15 border border-[#A9DFD8]/30 flex items-center justify-center text-[#A9DFD8]">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-extrabold text-white">
              Seguridad de tu cuenta · Autenticación en 2 Pasos (2FA / OTP)
            </h3>
            <p className="text-xs text-[#87888C]">
              Protege tu acceso ({currentUser.username || currentUser.email}) solicitando un código de 6 dígitos al iniciar sesión.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {currentUser.twoFactorEnabled ? (
            <>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Activo · {currentUser.twoFactorMethod === 'email' ? 'OTP Correo' : 'App Autenticadora'}
              </span>
              <button
                type="button"
                onClick={() => setShowDisable(prev => !prev)}
                className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-bold cursor-pointer"
              >
                Desactivar
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => startSetup('totp')}
                className="px-3 py-1.5 rounded-xl bg-[#A9DFD8]/15 hover:bg-[#A9DFD8]/25 border border-[#A9DFD8]/35 text-[#A9DFD8] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Smartphone className="w-3.5 h-3.5" />
                Activar App Autenticadora (TOTP)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => startSetup('email')}
                className="px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Mail className="w-3.5 h-3.5" />
                Activar OTP por Correo
              </button>
            </>
          )}
        </div>
      </div>

      {setupMethod && (
        <form
          onSubmit={confirmSetup}
          className="rounded-xl bg-[#171821] border border-white/[0.08] p-4 space-y-3"
        >
          {setupMethod === 'totp' ? (
            <div className="space-y-2 text-xs text-slate-300">
              <p>
                1. Abre <strong>Google Authenticator</strong>, <strong>Microsoft Authenticator</strong> o <strong>Authy</strong> y agrega una cuenta manual con esta clave:
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="px-3 py-1.5 rounded-lg bg-[#21222D] border border-white/10 font-mono text-sm font-bold text-[#A9DFD8] tracking-widest">
                  {secret}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(secret);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-bold text-white flex items-center gap-1 cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copiada' : 'Copiar clave'}
                </button>
                {otpauthUri && (
                  <a
                    href={otpauthUri}
                    className="px-2.5 py-1.5 rounded-lg bg-[#A9DFD8]/15 border border-[#A9DFD8]/30 text-[#A9DFD8] text-xs font-bold"
                  >
                    Abrir en app móvil
                  </a>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                2. Escribe el código de 6 dígitos que genera tu app para confirmar:
              </p>
            </div>
          ) : (
            <p className="text-xs text-slate-300">
              Ingresa el código de 6 dígitos que acabamos de enviar a tu correo electrónico:
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              className="w-36 px-3 py-2 rounded-xl bg-[#21222D] border border-white/15 text-center font-mono text-base font-bold tracking-[0.3em] text-white focus:outline-none focus:border-[#A9DFD8]"
            />
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-40"
            >
              Confirmar y Activar
            </button>
            <button
              type="button"
              onClick={() => setSetupMethod(null)}
              className="px-3 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-white cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {showDisable && (
        <form
          onSubmit={handleDisable}
          className="rounded-xl bg-[#171821] border border-rose-500/25 p-3.5 flex flex-wrap items-center gap-2"
        >
          <input
            type="password"
            required
            value={disablePassword}
            onChange={e => setDisablePassword(e.target.value)}
            placeholder="Confirma tu contraseña actual"
            className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl bg-[#21222D] border border-white/10 text-xs text-white"
          />
          <button
            type="submit"
            disabled={busy}
            className="px-3.5 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            Confirmar desactivación
          </button>
        </form>
      )}

      {feedback && (
        <div
          className={`text-xs px-3 py-2 rounded-xl border ${
            feedback.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      )}
    </div>
  );
};
