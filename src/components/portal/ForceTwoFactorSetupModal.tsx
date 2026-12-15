/**
 * Pantalla obligatoria de configuración de OTP (2FA) para TODOS los usuarios
 * que aún no tienen un método de verificación en dos pasos activado.
 */

import React, { useState } from 'react';
import { Check, Copy, LogOut, Mail, ShieldCheck, Smartphone } from 'lucide-react';
import type { PortalUser } from '../../types/portal';

interface ForceTwoFactorSetupModalProps {
  user: PortalUser;
  onCompleted: (updatedUser: PortalUser) => void;
  onLogout: () => void;
}

export const ForceTwoFactorSetupModal: React.FC<ForceTwoFactorSetupModalProps> = ({
  user,
  onCompleted,
  onLogout,
}) => {
  const [setupMethod, setSetupMethod] = useState<'totp' | 'email' | null>(null);
  const [secret, setSecret] = useState('');
  const [otpauthUri, setOtpauthUri] = useState('');
  const [code, setCode] = useState('');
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
        credentials: 'include',
        body: JSON.stringify({ method }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo iniciar la configuración OTP.');
      }
      setSetupMethod(method);
      setSecret(data.secret || '');
      setOtpauthUri(data.otpauthUri || '');
      if (data.message) setFeedback({ type: 'ok', text: data.message });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Error iniciando OTP.' });
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
      setFeedback({ type: 'err', text: 'Ingresa el código de 6 dígitos.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/auth/2fa/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ code: code.replace(/\s+/g, '') }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.user) {
        throw new Error(data?.error || 'Código incorrecto.');
      }
      onCompleted(data.user);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Error confirmando OTP.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ground-inverse fixed inset-0 z-[190] bg-[#0F111A]/95 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-2xl bg-[#181B26] border border-white/[0.1] shadow-2xl p-6 space-y-5 text-slate-100">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-teal-500/15 border border-teal-400/30 flex items-center justify-center text-teal-300 shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-teal-300">
                Seguridad obligatoria de cuenta
              </span>
              <h2 className="text-lg font-extrabold text-white">
                Configura tu verificación OTP (2FA)
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Salir</span>
          </button>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          Hola <strong className="text-white">{user.name}</strong>. Por política de seguridad de CemenQtime,
          todos los usuarios deben activar su código OTP de 6 dígitos antes de ingresar al portal.
        </p>

        {feedback && (
          <div
            className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold border ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {!setupMethod ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void startSetup('totp')}
              className="p-4 rounded-xl bg-[#21222D] hover:bg-[#282A38] border border-teal-400/30 text-left space-y-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <div className="w-9 h-9 rounded-lg bg-teal-500/15 text-teal-300 flex items-center justify-center">
                <Smartphone className="w-4 h-4" />
              </div>
              <div className="text-sm font-bold text-white">App Autenticador</div>
              <p className="text-[11px] text-slate-400">
                Google Authenticator, Microsoft Authenticator o Authy (recomendado, funciona sin correo).
              </p>
            </button>

            <button
              type="button"
              disabled={busy || !user.email}
              onClick={() => void startSetup('email')}
              className="p-4 rounded-xl bg-[#21222D] hover:bg-[#282A38] border border-white/[0.1] text-left space-y-2 transition-colors cursor-pointer disabled:opacity-40"
            >
              <div className="w-9 h-9 rounded-lg bg-sky-500/15 text-sky-300 flex items-center justify-center">
                <Mail className="w-4 h-4" />
              </div>
              <div className="text-sm font-bold text-white">OTP por Correo</div>
              <p className="text-[11px] text-slate-400">
                {user.email
                  ? `Recibe un código de 6 dígitos en ${user.email} cada vez que inicies sesión.`
                  : 'Tu cuenta no tiene correo registrado; usa App Autenticador.'}
              </p>
            </button>
          </div>
        ) : (
          <form onSubmit={confirmSetup} className="space-y-4">
            {setupMethod === 'totp' && secret && (
              <div className="p-4 rounded-xl bg-[#11131D] border border-white/[0.08] space-y-3">
                <p className="text-xs text-slate-300">
                  1. Abre tu app autenticadora (Google / Microsoft Authenticator) y agrega una cuenta nueva con esta clave secreta:
                </p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-3 py-2 rounded-lg bg-black/40 border border-white/[0.08] font-mono text-xs text-teal-300 tracking-wider break-all">
                    {secret}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(secret);
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1800);
                    }}
                    className="px-3 py-2 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/30 text-teal-300 text-xs font-bold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>
                {otpauthUri && (
                  <p className="text-[10px] text-slate-500 font-mono break-all">
                    Cuenta: {user.username || user.email} · Emisor: CemenQtime
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                {setupMethod === 'totp'
                  ? '2. Ingresa el código de 6 dígitos generado por tu app'
                  : 'Ingresa el código de 6 dígitos enviado a tu correo'}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full px-4 py-3 rounded-xl bg-[#0F111A] border border-white/[0.12] text-center font-mono text-xl font-bold tracking-[0.4em] text-white focus:outline-none focus:border-teal-400"
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setSetupMethod(null);
                  setCode('');
                  setFeedback(null);
                }}
                className="px-3.5 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cambiar método
              </button>
              <button
                type="submit"
                disabled={busy || code.length < 6}
                className="px-5 py-2.5 rounded-xl bg-teal-400 hover:bg-teal-300 text-slate-950 text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Validando...' : 'Activar OTP y entrar'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
