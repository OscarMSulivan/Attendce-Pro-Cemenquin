/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, KeyRound, Lock, LogOut } from 'lucide-react';
import type { PortalUser } from '../../types/portal';

interface ForcePasswordChangeModalProps {
  user: PortalUser;
  onPasswordChanged: (updatedUser: PortalUser) => void;
  onLogout: () => void;
}

export const ForcePasswordChangeModal: React.FC<ForcePasswordChangeModalProps> = ({
  user,
  onPasswordChanged,
  onLogout,
}) => {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.trim().length < 6) {
      setError('Tu nueva contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (newPassword.trim() !== confirmPassword.trim()) {
      setError('Las contraseñas no coinciden.');
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: newPassword.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.user) {
        throw new Error(data?.error || 'No se pudo actualizar la contraseña.');
      }
      onPasswordChanged(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando contraseña.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="ground-inverse min-h-screen bg-[#07080D] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl border border-white/[0.12] bg-[#141722]/95 backdrop-blur-2xl shadow-2xl p-6 sm:p-8 space-y-5">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#A9DFD8]/15 border border-[#A9DFD8]/30 text-[11px] font-bold text-[#A9DFD8]">
            <KeyRound className="w-3.5 h-3.5" />
            Primer Inicio de Sesión
          </div>
          <h1 className="text-xl font-black text-white">Crea tu contraseña personal</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Hola <strong className="text-slate-200">{user.name}</strong>. Ingresaste con una contraseña temporal; por seguridad define tu contraseña definitiva para continuar al portal.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1.5">
              Nueva contraseña (mín. 6 caracteres)
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPass ? 'text' : 'password'}
                required
                minLength={6}
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                placeholder="Escribe tu nueva contraseña"
                className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#0D0F18] border border-white/15 text-sm text-white focus:outline-none focus:border-[#A9DFD8]"
              />
              <button
                type="button"
                onClick={() => setShowPass(prev => !prev)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1.5">
              Confirmar nueva contraseña
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPass ? 'text' : 'password'}
                required
                minLength={6}
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                placeholder="Repite tu nueva contraseña"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0D0F18] border border-white/15 text-sm text-white focus:outline-none focus:border-[#A9DFD8]"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={onLogout}
              className="px-3.5 py-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-bold text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Salir
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#A9DFD8] to-[#20AEF3] text-[#0B0F17] text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              {isSaving ? 'Guardando...' : 'Guardar contraseña y entrar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
