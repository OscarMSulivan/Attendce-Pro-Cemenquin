/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ShieldCheck,
  Lock,
  User,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Mail,
  ArrowLeft,
  ArrowRight,
  Send,
  Sun,
  Moon,
  Sparkles,
} from 'lucide-react';
import { PortalUser, getUserAllowedLists } from '../../types/portal';
import { PortalService } from '../../services/portalService';

interface LoginViewProps {
  users: PortalUser[];
  onLoginSuccess: (user: PortalUser) => void;
  onResetUserPassword?: (userId: string, newPassword: string) => void;
  theme?: 'dark' | 'light';
  onToggleTheme?: () => void;
}

const REMEMBER_USER_KEY = 'cemenqtime_remembered_user_v1';
const CEMENQUIN_LOGO_PATH =
  '/assets/aistudio/623410255_1517285780403715_965041871524205859_n_cf013194.jpg';

export const LoginView: React.FC<LoginViewProps> = ({
  users,
  onLoginSuccess,
  onResetUserPassword,
  theme = 'light',
  onToggleTheme,
}) => {
  const isLight = theme !== 'dark';
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorShakeKey, setErrorShakeKey] = useState(0);
  const [authenticatingUser, setAuthenticatingUser] = useState<PortalUser | null>(null);
  const [authStepIndex, setAuthStepIndex] = useState(0);
  const [logoError, setLogoError] = useState(false);
  const [focusedField, setFocusedField] = useState<'id' | 'pass' | 'rec' | null>(null);
  const [serverStatus, setServerStatus] = useState<'checking' | 'online' | 'offline'>('checking');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/health', { cache: 'no-store' })
      .then(res => {
        if (!cancelled) setServerStatus(res.ok ? 'online' : 'offline');
      })
      .catch(() => {
        if (!cancelled) setServerStatus('offline');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Estado para Recuperación de Contraseña por Correo
  const [isRecoveryMode, setIsRecoveryMode] = useState(false);
  const [recoveryStep, setRecoveryStep] = useState<'request' | 'verify' | 'done'>('request');
  const [recoveryIdentifier, setRecoveryIdentifier] = useState('');
  const [isSendingCode, setIsSendingCode] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoveryInfo, setRecoveryInfo] = useState<{
    userId: string;
    userName: string;
    userEmail: string;
    expectedCode: string;
    emailSent: boolean;
    smtpErrorMsg?: string;
  } | null>(null);
  const [enteredCode, setEnteredCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Paso 2 de Login (2FA / OTP)
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<{
    token: string;
    method: 'totp' | 'email';
    maskedEmail?: string;
    otpTrustDays?: number;
  } | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [isVerifying2FA, setIsVerifying2FA] = useState(false);

  useEffect(() => {
    try {
      const savedUser = localStorage.getItem(REMEMBER_USER_KEY);
      if (savedUser) {
        setIdentifier(savedUser);
        setRememberMe(true);
      }
    } catch {
      // ignore localStorage errors
    }
  }, []);

  const triggerAnimatedLogin = (user: PortalUser) => {
    setErrorMsg(null);
    try {
      if (rememberMe && identifier.trim()) {
        localStorage.setItem(REMEMBER_USER_KEY, identifier.trim());
      } else {
        localStorage.removeItem(REMEMBER_USER_KEY);
      }
    } catch {
      // ignore
    }
    setAuthStepIndex(0);
    setAuthenticatingUser(user);
    window.setTimeout(() => {
      setAuthStepIndex(1);
    }, 380);
    window.setTimeout(() => {
      onLoginSuccess(user);
    }, 920);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const result = await PortalService.loginWithServer(identifier, password);
    if (result.ok && result.requiresTwoFactor && result.challengeToken) {
      setTwoFactorChallenge({
        token: result.challengeToken,
        method: result.method === 'email' ? 'email' : 'totp',
        maskedEmail: result.maskedEmail,
        otpTrustDays: result.otpTrustDays,
      });
      setTwoFactorCode('');
      return;
    }
    if (!result.ok || !result.user) {
      setErrorMsg(
        result.error ||
          'Usuario, número de empleado o contraseña incorrectos. Verifica tus datos de acceso.'
      );
      setErrorShakeKey((prev) => prev + 1);
      return;
    }

    triggerAnimatedLogin(result.user);
  };

  const handleVerifyTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!twoFactorChallenge) return;
    setErrorMsg(null);
    setIsVerifying2FA(true);
    try {
      const result = await PortalService.verifyTwoFactorLogin(
        twoFactorChallenge.token,
        twoFactorCode.trim()
      );
      if (!result.ok || !result.user) {
        setErrorMsg(result.error || 'Código de 6 dígitos incorrecto.');
        setErrorShakeKey((prev) => prev + 1);
        return;
      }
      setTwoFactorChallenge(null);
      triggerAnimatedLogin(result.user);
    } finally {
      setIsVerifying2FA(false);
    }
  };

  const handleRequestRecoveryCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryError(null);
    const cleanId = recoveryIdentifier.trim().toLowerCase();
    if (!cleanId) {
      setRecoveryError('Ingresa tu correo electrónico, usuario o número de empleado.');
      return;
    }

    setIsSendingCode(true);
    try {
      let handledByServer = false;
      if (typeof window !== 'undefined' && window.location.protocol !== 'file:') {
        try {
          const res = await fetch('/api/auth/recover-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: cleanId,
              users,
            }),
          });
          const data = await res.json();
          if (data && data.ok) {
            setRecoveryInfo({
              userId: data.userId,
              userName: data.userName,
              userEmail: data.userEmail,
              expectedCode: data.fallbackCode ? String(data.fallbackCode) : '',
              emailSent: Boolean(data.emailSent),
              smtpErrorMsg: data.smtpErrorMsg,
            });
            setRecoveryStep('verify');
            handledByServer = true;
          } else if (data && data.error) {
            setRecoveryError(data.error);
            handledByServer = true;
          }
        } catch {
          // Fallback local si el servidor no responde
        }
      }

      if (!handledByServer) {
        const cleanNumeric = cleanId.replace(/^0+/, '');
        const matched = users.find((u) => {
          if (!u.active) return false;
          const emailMatch = u.email.trim().toLowerCase() === cleanId;
          const userMatch = (u.username || '').trim().toLowerCase() === cleanId;
          const empRaw = (u.employeeId || '').trim().toLowerCase();
          const empMatch =
            Boolean(empRaw) &&
            (empRaw === cleanId ||
              (Boolean(cleanNumeric) && empRaw.replace(/^0+/, '') === cleanNumeric));
          return emailMatch || userMatch || empMatch;
        });

        if (!matched) {
          setRecoveryError(
            'No se encontró ningún usuario activo con ese correo, usuario o número de empleado.'
          );
        } else {
          const fallbackCode = String(Math.floor(100000 + Math.random() * 900000));
          setRecoveryInfo({
            userId: matched.id,
            userName: matched.name,
            userEmail: matched.email,
            expectedCode: fallbackCode,
            emailSent: false,
          });
          setRecoveryStep('verify');
        }
      }
    } finally {
      setIsSendingCode(false);
    }
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryError(null);
    if (!recoveryInfo) return;

    if (newPassword.trim().length < 4) {
      setRecoveryError('La nueva contraseña debe tener al menos 4 caracteres.');
      return;
    }

    if (newPassword.trim() !== confirmNewPassword.trim()) {
      setRecoveryError('Las contraseñas no coinciden. Verifícalas.');
      return;
    }

    let verifiedOnServer = false;
    try {
      const res = await fetch('/api/auth/verify-reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: recoveryInfo.userId,
          code: enteredCode.trim(),
          newPassword: newPassword.trim(),
          users,
        }),
      });
      const data = await res.json();
      if (data && data.ok) {
        verifiedOnServer = true;
      } else if (data && data.error) {
        setRecoveryError(data.error);
        return;
      }
    } catch {
      // Modo offline
    }

    if (!verifiedOnServer) {
      if (!recoveryInfo.expectedCode || enteredCode.trim() !== recoveryInfo.expectedCode) {
        setRecoveryError('El código de verificación de 6 dígitos no coincide.');
        return;
      }
    }

    if (onResetUserPassword) {
      onResetUserPassword(recoveryInfo.userId, newPassword.trim());
    } else {
      const updatedUsers = users.map((u) =>
        u.id === recoveryInfo.userId ? { ...u, password: newPassword.trim() } : u
      );
      PortalService.saveUsers(updatedUsers);
    }

    setIdentifier(recoveryInfo.userEmail);
    setPassword(newPassword.trim());
    setRecoveryStep('done');
  };

  const openRecoveryMode = () => {
    setRecoveryIdentifier(identifier);
    setIsRecoveryMode(true);
    setRecoveryStep('request');
    setRecoveryError(null);
  };

  const closeRecoveryMode = () => {
    setIsRecoveryMode(false);
    setRecoveryStep('request');
    setRecoveryError(null);
    setRecoveryInfo(null);
    setEnteredCode('');
    setNewPassword('');
    setConfirmNewPassword('');
  };

  const renderLoginForm = () => {
    if (twoFactorChallenge) {
      return (
        <form onSubmit={handleVerifyTwoFactor} className="space-y-4">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-[#A9DFD8]">
              <KeyRound className="w-3 h-3" />
              Verificación en 2 Pasos (2FA)
            </span>
            <h2 className="text-2xl font-black tracking-tight text-white">
              Ingresa tu código OTP
            </h2>
            <p className="text-xs text-slate-300/80 leading-relaxed">
              {twoFactorChallenge.method === 'email'
                ? `Enviamos un código de 6 dígitos a ${twoFactorChallenge.maskedEmail || 'tu correo'}.`
                : 'Abre tu App Autenticadora (Google / Microsoft Authenticator) e ingresa el código de 6 dígitos.'}
            </p>
          </div>

          <div>
            <label
              htmlFor="login-2fa-code"
              className="text-[11px] font-semibold text-slate-300 block mb-1.5"
            >
              Código de 6 dígitos
            </label>
            <input
              id="login-2fa-code"
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              required
              value={twoFactorCode}
              onChange={(e) => {
                setTwoFactorCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                setErrorMsg(null);
              }}
              placeholder="000000"
              className="w-full rounded-full px-5 py-3 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 text-center font-mono text-lg font-black tracking-[0.35em] text-white placeholder-slate-500 outline-none"
            />
          </div>

          {typeof twoFactorChallenge.otpTrustDays === 'number' && twoFactorChallenge.otpTrustDays > 0 && (
            <p className="text-[11px] text-[#A9DFD8]/85 bg-[#A9DFD8]/10 border border-[#A9DFD8]/20 rounded-xl px-3 py-2 text-center">
              Este navegador quedará recordado por{' '}
              <strong>
                {twoFactorChallenge.otpTrustDays === 1
                  ? '1 día (24 h)'
                  : `${twoFactorChallenge.otpTrustDays} días`}
              </strong>
              ; no volverá a pedir código OTP hasta que venza el lapso.
            </p>
          )}

          {errorMsg && (
            <div className="p-3 rounded-2xl bg-rose-500/15 border border-rose-400/35 text-rose-200 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isVerifying2FA || twoFactorCode.length !== 6}
            className="btn-lift w-full py-3 px-5 rounded-full bg-gradient-to-r from-[#A9DFD8] via-[#7BD3C7] to-[#20AEF3] text-[#0B0F17] font-black text-xs tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <span>{isVerifying2FA ? 'Verificando código...' : 'Verificar y Entrar'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setTwoFactorChallenge(null);
              setTwoFactorCode('');
              setErrorMsg(null);
            }}
            className="w-full py-2 text-xs font-semibold text-slate-400 hover:text-white flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Volver al inicio de sesión
          </button>
        </form>
      );
    }

    return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-[#A9DFD8]">
          <Sparkles className="w-3 h-3" />
          Acceso al Portal
        </span>
        <h2 className="text-2xl sm:text-[26px] font-black tracking-tight text-white">
          Iniciar Sesión
        </h2>
        <p className="text-xs text-slate-300/75">
          Ingresa con tu correo, usuario o número de empleado.
        </p>
      </div>

      <div className="space-y-3 pt-1">
        <div>
          <label
            htmlFor="login-identifier"
            className="text-[11px] font-semibold text-slate-300 block mb-1.5"
          >
            Usuario / Correo / No. Empleado
          </label>
          <div className="relative">
            <User
              className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none transition-colors ${
                focusedField === 'id' ? 'text-[#A9DFD8]' : 'text-slate-400'
              }`}
            />
            <input
              id="login-identifier"
              type="text"
              value={identifier}
              onFocus={() => setFocusedField('id')}
              onBlur={() => setFocusedField(null)}
              onChange={(e) => {
                setIdentifier(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="Ej. admin, 00615 o correo@cemenquin.com"
              className="w-full rounded-full pl-10 pr-4 py-3 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 focus:bg-white/[0.1] text-white placeholder-slate-400 text-xs font-medium outline-none transition-all backdrop-blur-md"
              autoComplete="username"
              required
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="login-password"
            className="text-[11px] font-semibold text-slate-300 block mb-1.5"
          >
            Contraseña
          </label>
          <div className="relative">
            <Lock
              className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none transition-colors ${
                focusedField === 'pass' ? 'text-[#A9DFD8]' : 'text-slate-400'
              }`}
            />
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onFocus={() => setFocusedField('pass')}
              onBlur={() => setFocusedField(null)}
              onChange={(e) => {
                setPassword(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="••••••••"
              className="w-full rounded-full pl-10 pr-10 py-3 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 focus:bg-white/[0.1] text-white placeholder-slate-400 text-xs font-medium outline-none transition-all backdrop-blur-md"
              autoComplete="current-password"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer"
              title={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between pt-0.5 text-xs">
        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={rememberMe}
            onChange={(e) => setRememberMe(e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-[#A9DFD8]"
          />
          <span className="text-slate-300/80">Recordar usuario</span>
        </label>

        <button
          type="button"
          onClick={openRecoveryMode}
          className="font-semibold text-[#A9DFD8] hover:text-white transition-colors cursor-pointer"
        >
          ¿Olvidaste tu contraseña?
        </button>
      </div>

      <AnimatePresence>
        {errorMsg && (
          <motion.div
            key={errorShakeKey}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: [-6, 6, -4, 4, 0] }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.32 }}
            className="p-3 rounded-2xl bg-rose-500/15 border border-rose-400/35 text-rose-200 text-xs flex items-start gap-2 backdrop-blur-md"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{errorMsg}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <button
        type="submit"
        disabled={Boolean(authenticatingUser)}
        className="btn-lift group w-full py-3 px-5 rounded-full bg-gradient-to-r from-[#A9DFD8] via-[#7BD3C7] to-[#20AEF3] text-[#0B0F17] font-black text-xs tracking-wide flex items-center justify-center gap-2 shadow-[0_12px_30px_-8px_rgba(169,223,216,0.45)] transition-all cursor-pointer disabled:opacity-50"
      >
        <span>{authenticatingUser ? 'Verificando acceso...' : 'Entrar a CemenQtime'}</span>
        <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-1" />
      </button>

      <p className="text-[11px] text-center text-slate-400 pt-1">
        ¿No tienes cuenta? Solicita tu alta con <strong>Recursos Humanos</strong>.
      </p>
    </form>
    );
  };

  const renderRecoveryForm = () => (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-[#A9DFD8]">
            <KeyRound className="w-3 h-3" />
            Verificación Segura
          </span>
          <h2 className="text-2xl font-black tracking-tight text-white">
            Recuperar Acceso
          </h2>
        </div>
        <button
          type="button"
          onClick={closeRecoveryMode}
          className="lg:hidden px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] font-bold text-white flex items-center gap-1 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Login
        </button>
      </div>

      <AnimatePresence mode="wait">
        {recoveryStep === 'request' && (
          <motion.form
            key="rec-step-request"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            onSubmit={handleRequestRecoveryCode}
            className="space-y-4"
          >
            <p className="text-xs text-slate-300/80 leading-relaxed">
              Ingresa tu correo electrónico, usuario o número de empleado para enviarte un código de verificación de 6 dígitos (vigencia 10 min).
            </p>
            <div>
              <label className="text-[11px] font-semibold text-slate-300 block mb-1.5">
                Correo, usuario o No. de empleado
              </label>
              <div className="relative">
                <Mail
                  className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none transition-colors ${
                    focusedField === 'rec' ? 'text-[#A9DFD8]' : 'text-slate-400'
                  }`}
                />
                <input
                  type="text"
                  value={recoveryIdentifier}
                  onFocus={() => setFocusedField('rec')}
                  onBlur={() => setFocusedField(null)}
                  onChange={(e) => {
                    setRecoveryIdentifier(e.target.value);
                    setRecoveryError(null);
                  }}
                  placeholder="correo@cemenquin.com o #00615"
                  className="w-full rounded-full pl-10 pr-4 py-3 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 focus:bg-white/[0.1] text-white placeholder-slate-400 text-xs font-medium outline-none transition-all backdrop-blur-md"
                  required
                />
              </div>
            </div>

            {recoveryError && (
              <div className="p-3 rounded-2xl bg-rose-500/15 border border-rose-400/35 text-rose-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{recoveryError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSendingCode}
              className="btn-lift w-full py-3 px-5 rounded-full bg-gradient-to-r from-[#A9DFD8] via-[#7BD3C7] to-[#20AEF3] text-[#0B0F17] font-black text-xs flex items-center justify-center gap-2 shadow-[0_12px_30px_-8px_rgba(169,223,216,0.45)] cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{isSendingCode ? 'Enviando código...' : 'Enviar código de verificación'}</span>
            </button>
          </motion.form>
        )}

        {recoveryStep === 'verify' && recoveryInfo && (
          <motion.form
            key="rec-step-verify"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            onSubmit={handleConfirmResetPassword}
            className="space-y-3"
          >
            {recoveryInfo.emailSent ? (
              <div className="p-3 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 text-xs space-y-0.5">
                <p className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  Código enviado a {recoveryInfo.userEmail}
                </p>
                <p className="text-[11px] text-emerald-200/80">
                  Vigencia 10 min · Revisa tu bandeja o spam.
                </p>
              </div>
            ) : (
              <div className="p-3 rounded-2xl bg-amber-500/15 border border-amber-400/35 text-amber-200 text-xs space-y-1">
                <p className="font-bold">Cuenta localizada: {recoveryInfo.userName}</p>
                {recoveryInfo.expectedCode && (
                  <p className="text-[11px]">
                    Código temporal:{' '}
                    <strong className="font-mono text-white bg-black/40 px-2 py-0.5 rounded border border-amber-400/40">
                      {recoveryInfo.expectedCode}
                    </strong>
                  </p>
                )}
              </div>
            )}

            <input
              type="text"
              maxLength={6}
              value={enteredCode}
              onChange={(e) => {
                setEnteredCode(e.target.value);
                setRecoveryError(null);
              }}
              placeholder="Código de 6 dígitos"
              className="w-full rounded-full px-4 py-2.5 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 text-white text-sm font-mono font-bold tracking-[0.35em] text-center outline-none tabular-nums"
              required
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  setRecoveryError(null);
                }}
                placeholder="Nueva contraseña"
                className="w-full rounded-full px-4 py-2.5 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 text-white placeholder-slate-400 text-xs outline-none"
                required
              />
              <input
                type="password"
                value={confirmNewPassword}
                onChange={(e) => {
                  setConfirmNewPassword(e.target.value);
                  setRecoveryError(null);
                }}
                placeholder="Confirmar contraseña"
                className="w-full rounded-full px-4 py-2.5 bg-white/[0.06] border border-white/15 focus:border-[#A9DFD8]/70 text-white placeholder-slate-400 text-xs outline-none"
                required
              />
            </div>

            {recoveryError && (
              <div className="p-2.5 rounded-2xl bg-rose-500/15 border border-rose-400/35 text-rose-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{recoveryError}</span>
              </div>
            )}

            <button
              type="submit"
              className="btn-lift w-full py-3 px-5 rounded-full bg-gradient-to-r from-[#A9DFD8] via-[#7BD3C7] to-[#20AEF3] text-[#0B0F17] font-black text-xs flex items-center justify-center gap-2 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Guardar nueva contraseña</span>
            </button>
          </motion.form>
        )}

        {recoveryStep === 'done' && (
          <motion.div
            key="rec-step-done"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.25 }}
            className="p-5 rounded-2xl bg-emerald-500/10 border border-emerald-400/30 text-center space-y-3"
          >
            <CheckCircle2 className="w-9 h-9 text-[#A9DFD8] mx-auto" />
            <div className="space-y-1">
              <h3 className="text-sm font-extrabold text-white">Contraseña actualizada</h3>
              <p className="text-xs text-slate-300">
                Tu nueva contraseña ya está sincronizada en el servidor.
              </p>
            </div>
            <button
              type="button"
              onClick={closeRecoveryMode}
              className="w-full py-2.5 px-4 rounded-full bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#0B0F17] font-black text-xs cursor-pointer"
            >
              Volver al inicio de sesión
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  return (
    <div
      className={`ground-inverse min-h-screen w-full flex items-center justify-center p-4 sm:p-6 lg:p-10 relative overflow-hidden transition-colors ${
        isLight ? 'bg-[#0F172A]' : 'bg-[#07090E]'
      } text-white`}
    >
      {/* FONDO GEOMÉTRICO FACETADO (OBSIDIAN CONCRETE — ESTILO GLASSY V2 + IDENTIDAD CEMENQUIN) */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <svg
          className="absolute inset-0 w-full h-full opacity-90"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="cq-facet-a" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#1b2232" />
              <stop offset="100%" stopColor="#090c14" />
            </linearGradient>
            <linearGradient id="cq-facet-b" x1="100%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#202a3d" />
              <stop offset="100%" stopColor="#0b0f19" />
            </linearGradient>
            <linearGradient id="cq-edge-glow" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(169,223,216,0.0)" />
              <stop offset="50%" stopColor="rgba(169,223,216,0.45)" />
              <stop offset="100%" stopColor="rgba(32,174,243,0.0)" />
            </linearGradient>
          </defs>
          <rect width="1440" height="900" fill="#06080d" />
          <polygon points="-40,-20 420,-20 260,290 -40,210" fill="url(#cq-facet-a)" stroke="rgba(255,255,255,0.06)" strokeWidth="1.5" />
          <polygon points="445,-20 960,-20 790,260 310,270" fill="url(#cq-facet-b)" stroke="rgba(255,255,255,0.07)" strokeWidth="1.5" />
          <polygon points="990,-20 1480,-20 1480,310 830,245" fill="url(#cq-facet-a)" stroke="rgba(255,255,255,0.06)" strokeWidth="1.5" />
          <polygon points="-40,240 275,315 180,670 -40,610" fill="url(#cq-facet-b)" stroke="rgba(255,255,255,0.06)" strokeWidth="1.5" />
          <polygon points="300,305 805,290 680,645 215,660" fill="url(#cq-facet-a)" stroke="rgba(255,255,255,0.05)" strokeWidth="1.5" />
          <polygon points="835,280 1480,340 1480,680 715,635" fill="url(#cq-facet-b)" stroke="rgba(255,255,255,0.08)" strokeWidth="1.5" />
          <polygon points="-40,645 200,700 410,930 -40,930" fill="url(#cq-facet-a)" stroke="rgba(255,255,255,0.06)" strokeWidth="1.5" />
          <polygon points="225,690 700,675 940,930 435,930" fill="url(#cq-facet-b)" stroke="rgba(255,255,255,0.06)" strokeWidth="1.5" />
          <polygon points="730,665 1480,715 1480,930 975,930" fill="url(#cq-facet-a)" stroke="rgba(255,255,255,0.07)" strokeWidth="1.5" />
          <line x1="835" y1="280" x2="1480" y2="340" stroke="url(#cq-edge-glow)" strokeWidth="2" />
          <line x1="445" y1="0" x2="310" y2="270" stroke="url(#cq-edge-glow)" strokeWidth="1.5" />
        </svg>

        <div
          className="absolute top-[12%] left-[18%] w-[460px] h-[360px] rounded-full opacity-25 blur-[120px]"
          style={{ background: 'radial-gradient(circle, rgba(169,223,216,0.7) 0%, transparent 70%)' }}
        />
        <div
          className="absolute bottom-[10%] right-[16%] w-[480px] h-[360px] rounded-full opacity-25 blur-[120px]"
          style={{ background: 'radial-gradient(circle, rgba(32,174,243,0.65) 0%, transparent 70%)' }}
        />
      </div>

      {/* OVERLAY CINEMÁTICO DE ACCESO VERIFICADO */}
      <AnimatePresence>
        {authenticatingUser && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-md flex flex-col items-center justify-center p-6 ground-inverse"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: -10 }}
              transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
              className="w-full max-w-md rounded-3xl bg-white/[0.08] backdrop-blur-2xl border border-white/20 shadow-[0_28px_80px_rgba(0,0,0,0.65)] p-8 text-center space-y-5 relative overflow-hidden"
            >
              <div className="absolute -top-16 left-1/2 -translate-x-1/2 w-56 h-32 rounded-full bg-emerald-500/25 blur-2xl pointer-events-none" />
              <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                <motion.div
                  animate={{ rotate: 360 }}
                  transition={{ duration: 3, repeat: Infinity, ease: 'linear' }}
                  className="absolute inset-0 rounded-2xl border-2 border-dashed border-[#A9DFD8]/50"
                />
                <motion.div
                  initial={{ scale: 0.7 }}
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 18 }}
                  className="w-12 h-12 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-[#A9DFD8]"
                >
                  <ShieldCheck className="w-6 h-6" />
                </motion.div>
              </div>
              <div className="space-y-1.5 relative z-10">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-semibold text-[#A9DFD8]">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                  Identidad verificada
                </span>
                <h2 className="text-xl font-bold text-white tracking-tight pt-1">
                  Hola, {authenticatingUser.name}
                </h2>
                {authenticatingUser.employeeId && (
                  <p className="text-xs font-mono text-[#A9DFD8] font-medium tabular-nums">
                    ID Colaborador: #{authenticatingUser.employeeId}
                  </p>
                )}
                <AnimatePresence mode="wait">
                  <motion.p
                    key={authStepIndex}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.18 }}
                    className="text-xs text-slate-300 pt-1"
                  >
                    {authStepIndex === 0
                      ? 'Validando credenciales y permisos de módulo...'
                      : authenticatingUser.role === 'supervisor'
                      ? `Sincronizando listas asignadas: ${getUserAllowedLists(authenticatingUser).join(', ')}`
                      : 'Abriendo consola de Recursos Humanos y Nómina...'}
                  </motion.p>
                </AnimatePresence>
              </div>
              <div className="w-full h-1.5 rounded-full bg-black/40 overflow-hidden border border-white/10">
                <motion.div
                  initial={{ width: '0%' }}
                  animate={{ width: '100%' }}
                  transition={{ duration: 0.85, ease: [0.22, 1, 0.36, 1] }}
                  className="h-full bg-gradient-to-r from-[#0D9488] via-[#10B981] to-[#A9DFD8] rounded-full"
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* BARRA FLOTANTE SUPERIOR (Estado del servidor + Tema) */}
      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-20 flex items-center gap-2">
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold backdrop-blur-xl border ${
            serverStatus === 'online'
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
              : serverStatus === 'offline'
              ? 'bg-amber-500/15 text-amber-300 border-amber-400/30'
              : 'bg-white/[0.08] text-slate-300 border-white/15'
          }`}
          title="Estado de conexión con el servidor CemenQtime"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              serverStatus === 'online'
                ? 'bg-emerald-400 animate-pulse'
                : serverStatus === 'offline'
                ? 'bg-amber-400'
                : 'bg-slate-400'
            }`}
          />
          {serverStatus === 'online'
            ? 'En línea'
            : serverStatus === 'offline'
            ? 'Sin conexión'
            : 'Conectando…'}
        </span>
        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            className="px-3 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] backdrop-blur-xl border border-white/15 text-white flex items-center gap-1.5 text-[11px] font-bold cursor-pointer"
            title={isLight ? 'Cambiar a Modo Oscuro' : 'Cambiar a Modo Claro'}
          >
            {isLight ? (
              <>
                <Moon className="w-3.5 h-3.5 text-[#A9DFD8]" />
                <span>Oscuro</span>
              </>
            ) : (
              <>
                <Sun className="w-3.5 h-3.5 text-[#FEB95A]" />
                <span>Claro</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* TARJETA CENTRAL GLASSY V2 CON PANEL DESLIZANTE (IZQUIERDA ↔ DERECHA) */}
      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10 w-full max-w-[960px] min-h-[580px] rounded-[28px] border border-white/20 bg-white/[0.06] backdrop-blur-2xl shadow-[0_32px_90px_-15px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.22)] overflow-hidden"
      >
        <div
          className="pointer-events-none absolute inset-0 z-0 opacity-35"
          style={{
            background:
              'linear-gradient(118deg, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0.03) 22%, transparent 45%, rgba(169,223,216,0.06) 72%, rgba(255,255,255,0.09) 100%)',
          }}
        />

        {/* === DESKTOP: 2 MITADES + PANEL DE VIDRIO DESLIZANTE === */}
        <div className="hidden lg:grid lg:grid-cols-2 min-h-[580px] relative z-10">
          {/* MITAD IZQUIERDA: RECUPERAR CONTRASEÑA */}
          <motion.div
            animate={{
              opacity: isRecoveryMode ? 1 : 0,
              x: isRecoveryMode ? 0 : -24,
            }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
            className={`p-10 flex flex-col justify-center ${
              isRecoveryMode ? 'pointer-events-auto' : 'pointer-events-none select-none'
            }`}
          >
            {renderRecoveryForm()}
          </motion.div>

          {/* MITAD DERECHA: INICIAR SESIÓN */}
          <motion.div
            animate={{
              opacity: !isRecoveryMode ? 1 : 0,
              x: !isRecoveryMode ? 0 : 24,
            }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
            className={`p-10 flex flex-col justify-center ${
              !isRecoveryMode ? 'pointer-events-auto' : 'pointer-events-none select-none'
            }`}
          >
            {renderLoginForm()}
          </motion.div>

          {/* PANEL GLASSY DESLIZANTE (50% ancho — física spring izquierda ↔ derecha) */}
          <motion.div
            initial={false}
            animate={{ x: isRecoveryMode ? '100%' : '0%' }}
            transition={{ type: 'spring', stiffness: 230, damping: 28 }}
            className="absolute inset-y-0 left-0 w-1/2 z-20 p-10 flex flex-col justify-between overflow-hidden bg-gradient-to-br from-white/[0.13] via-white/[0.06] to-slate-950/60 backdrop-blur-3xl shadow-[0_0_60px_rgba(0,0,0,0.45)]"
            style={{
              borderRightWidth: isRecoveryMode ? 0 : 1,
              borderLeftWidth: isRecoveryMode ? 1 : 0,
              borderColor: 'rgba(255,255,255,0.2)',
            }}
          >
            <div
              className="pointer-events-none absolute -inset-y-10 -left-12 w-32 rotate-12 opacity-25"
              style={{
                background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.6), transparent)',
              }}
            />

            <div className="relative z-10 flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#0a1e5e] p-0.5 border border-white/25 shadow-lg shrink-0 overflow-hidden flex items-center justify-center">
                {!logoError ? (
                  <img
                    src={CEMENQUIN_LOGO_PATH}
                    alt="Cemenquin"
                    referrerPolicy="no-referrer"
                    onError={() => setLogoError(true)}
                    className="w-full h-full object-cover rounded-[13px]"
                  />
                ) : (
                  <span className="text-xs font-black text-white">CQ</span>
                )}
              </div>
              <div>
                <div className="text-lg font-black tracking-tight text-white leading-none">
                  Cemen<span className="text-[#A9DFD8]">Qtime</span>
                </div>
                <span className="text-[11px] text-slate-300/80 block mt-0.5">
                  Cemenquin® · Recursos Humanos
                </span>
              </div>
            </div>

            <AnimatePresence mode="wait">
              {!isRecoveryMode ? (
                <motion.div
                  key="overlay-welcome"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={{ duration: 0.25 }}
                  className="relative z-10 space-y-5 my-auto"
                >
                  <div className="space-y-2">
                    <h1 className="text-4xl font-black tracking-tight text-white leading-[1.06]">
                      ¡HOLA,
                      <br />
                      <span className="text-[#A9DFD8]">BIENVENIDO!</span>
                    </h1>
                    <p className="text-xs text-slate-200/80 leading-relaxed max-w-[34ch]">
                      Gestiona asistencias biométricas ZKTeco, checador WhatsApp, dispersión semanal y nómina CONTPAQi en tiempo real.
                    </p>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={openRecoveryMode}
                      className="btn-lift group inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white/[0.1] hover:bg-white/[0.18] border border-white/25 text-white text-xs font-bold backdrop-blur-md transition-all cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-[#A9DFD8]" />
                      <span>¿Olvidaste tu contraseña?</span>
                      <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-1" />
                    </button>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="overlay-recovery"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={{ duration: 0.25 }}
                  className="relative z-10 space-y-5 my-auto"
                >
                  <div className="space-y-2">
                    <h1 className="text-4xl font-black tracking-tight text-white leading-[1.06]">
                      ¿LISTO PARA
                      <br />
                      <span className="text-[#A9DFD8]">ENTRAR?</span>
                    </h1>
                    <p className="text-xs text-slate-200/80 leading-relaxed max-w-[34ch]">
                      Por seguridad, las cuentas son creadas únicamente por Recursos Humanos. Recupera tu contraseña a la izquierda o regresa al acceso principal.
                    </p>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={closeRecoveryMode}
                      className="btn-lift group inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white/[0.1] hover:bg-white/[0.18] border border-white/25 text-white text-xs font-bold backdrop-blur-md transition-all cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 transition-transform group-hover:-translate-x-1" />
                      <span>Volver a Iniciar Sesión</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="relative z-10 pt-4 border-t border-white/12 flex items-center justify-between text-[11px] text-slate-300/75">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#A9DFD8]" />
                Acceso seguro por rol
              </span>
              <span className="font-mono text-[10px]">ZKTeco · WhatsApp · CONTPAQi</span>
            </div>
          </motion.div>
        </div>

        {/* === MÓVIL (< lg): TARJETA GLASSY COMPACTA CON TRANSICIÓN FLUIDA === */}
        <div className="lg:hidden relative z-10 p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3 pb-4 border-b border-white/12">
            <div className="w-10 h-10 rounded-xl bg-[#0a1e5e] p-0.5 border border-white/25 overflow-hidden shrink-0">
              {!logoError ? (
                <img
                  src={CEMENQUIN_LOGO_PATH}
                  alt="Cemenquin"
                  referrerPolicy="no-referrer"
                  onError={() => setLogoError(true)}
                  className="w-full h-full object-cover rounded-[10px]"
                />
              ) : (
                <span className="text-xs font-black text-white">CQ</span>
              )}
            </div>
            <div>
              <div className="text-base font-black text-white leading-none">
                Cemen<span className="text-[#A9DFD8]">Qtime</span>
              </div>
              <span className="text-[11px] text-slate-300/80">Módulo de Recursos Humanos</span>
            </div>
          </div>

          <AnimatePresence mode="wait">
            {!isRecoveryMode ? (
              <motion.div
                key="mobile-login"
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 16 }}
                transition={{ duration: 0.22 }}
              >
                {renderLoginForm()}
              </motion.div>
            ) : (
              <motion.div
                key="mobile-recovery"
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                transition={{ duration: 0.22 }}
              >
                {renderRecoveryForm()}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
};
