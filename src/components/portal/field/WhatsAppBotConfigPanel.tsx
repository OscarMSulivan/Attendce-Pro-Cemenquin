import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Link2,
  MessageCircle,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  Unlink,
  Zap,
  MapPin,
} from 'lucide-react';
import type { GeofenceConfig } from '../../../utils/geofence';

interface PhoneBinding {
  empleadoId: string;
  nombre: string;
  supervisor: string;
  puesto?: string;
  requireLocation?: boolean;
  requirePhoto?: boolean;
  geofenceId?: string;
  linkedAt: string;
}

interface LogEntry {
  id: string;
  time: string;
  direction: 'in' | 'out';
  phone: string;
  text: string;
  status?: string;
}

interface WhatsAppEmployeeOption {
  id: string;
  nombre: string;
  jefe?: string;
  telefono?: string;
}

interface WhatsAppBotConfigPanelProps {
  onShowToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
  employees?: WhatsAppEmployeeOption[];
}

export const WhatsAppBotConfigPanel: React.FC<WhatsAppBotConfigPanelProps> = ({
  onShowToast,
  employees = [],
}) => {
  const [enabled, setEnabled] = useState(false);
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [hasSavedToken, setHasSavedToken] = useState(false);
  const [maskedToken, setMaskedToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [appSecret, setAppSecret] = useState('');
  const [hasSavedAppSecret, setHasSavedAppSecret] = useState(false);
  const [maskedAppSecret, setMaskedAppSecret] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [geofences, setGeofences] = useState<GeofenceConfig[]>([]);
  const [phoneBindings, setPhoneBindings] = useState<Record<string, PhoneBinding>>({});
  const [recentLogs, setRecentLogs] = useState<LogEntry[]>([]);

  const [bindEmpSearch, setBindEmpSearch] = useState('');
  const [bindEmpId, setBindEmpId] = useState('');
  const [bindPhone, setBindPhone] = useState('');
  const [bindRequireLocation, setBindRequireLocation] = useState(true);
  const [bindRequirePhoto, setBindRequirePhoto] = useState(true);
  const [bindGeofenceId, setBindGeofenceId] = useState('');
  const [isBinding, setIsBinding] = useState(false);

  const [geoName, setGeoName] = useState('');
  const [geoLat, setGeoLat] = useState('');
  const [geoLng, setGeoLng] = useState('');
  const [geoRadius, setGeoRadius] = useState('150');
  const [isSavingGeo, setIsSavingGeo] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const [testPhoneTo, setTestPhoneTo] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadConfig = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const res = await fetch('/api/whatsapp/config');
      const data = await res.json();
      if (data.ok) {
        setEnabled(Boolean(data.enabled));
        setPhoneNumberId(data.phoneNumberId || '');
        setHasSavedToken(Boolean(data.hasAccessToken));
        setMaskedToken(data.maskedAccessToken || '');
        setHasSavedAppSecret(Boolean(data.hasAppSecret));
        setMaskedAppSecret(data.maskedAppSecret || '');
        setVerifyToken(data.verifyToken || '');
        setPortalUrl(data.portalUrl || window.location.origin);
        setWebhookUrl(data.webhookUrl || `${window.location.origin}/api/whatsapp/webhook`);
        setGeofences(Array.isArray(data.geofences) ? data.geofences : []);
        setPhoneBindings(data.phoneBindings || {});
        setRecentLogs(Array.isArray(data.recentLogs) ? data.recentLogs : []);
      }
    } catch {
      if (!silent) onShowToast('No se pudo cargar la configuración del Bot.', 'error');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const handleCopy = (val: string, key: string) => {
    navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setIsSaving(true);
    try {
      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          phoneNumberId: phoneNumberId.trim(),
          ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
          ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
          verifyToken: verifyToken.trim(),
          portalUrl: portalUrl.trim(),
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Error guardando configuración');
      setAccessToken('');
      setAppSecret('');
      setHasSavedToken(Boolean(data.hasAccessToken));
      setMaskedToken(data.maskedAccessToken || '');
      setHasSavedAppSecret(Boolean(data.hasAppSecret));
      setMaskedAppSecret(data.maskedAppSecret || '');
      onShowToast('Configuración de WhatsApp Cloud API guardada en el servidor.', 'success');
      await loadConfig(true);
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Error guardando configuración.',
        'error'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestMeta = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/whatsapp/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumberId: phoneNumberId.trim(),
          accessToken: accessToken.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setTestResult({ ok: true, message: data.message });
        onShowToast(data.message, 'success');
      } else {
        setTestResult({ ok: false, message: data.error || 'Credenciales inválidas.' });
        onShowToast(data.error || 'Error validando con Meta.', 'error');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error de red.';
      setTestResult({ ok: false, message: msg });
      onShowToast(msg, 'error');
    } finally {
      setIsTesting(false);
    }
  };

  const handleSendTestMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testPhoneTo.trim()) return;
    setIsSendingTest(true);
    try {
      const res = await fetch('/api/whatsapp/send-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: testPhoneTo.trim() }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'No se pudo enviar el mensaje.');
      onShowToast(data.message || 'Mensaje de prueba enviado.', 'success');
      await loadConfig(true);
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Error enviando mensaje de prueba.',
        'error'
      );
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleUnlinkPhone = async (phoneKey: string) => {
    try {
      const res = await fetch(`/api/whatsapp/bindings/${encodeURIComponent(phoneKey)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.ok) {
        setPhoneBindings(data.phoneBindings || {});
        onShowToast('Teléfono desvinculado.', 'info');
      }
    } catch {
      onShowToast('Error al desvincular teléfono.', 'error');
    }
  };

  const bindingsList = Object.entries(phoneBindings);

  return (
    <div className="space-y-5">
      {/* Credenciales Meta Cloud API */}
      <form
        onSubmit={handleSave}
        className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30">
              <MessageCircle className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-white">
                Credenciales de Meta WhatsApp Cloud API
              </h2>
              <p className="text-xs text-[#87888C]">
                Se guardan de forma privada en tu servidor VPS (nunca se suben a GitHub).
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#171821] border border-white/10 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={e => setEnabled(e.target.checked)}
              className="w-4 h-4 rounded accent-emerald-400"
            />
            <span className="text-xs font-extrabold text-emerald-300">
              {enabled ? 'Bot Real Activo' : 'Bot Pausado'}
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-[11px] font-bold uppercase text-[#87888C] mb-1">
              Phone Number ID (Meta) *
            </label>
            <input
              type="text"
              value={phoneNumberId}
              onChange={e => setPhoneNumberId(e.target.value)}
              placeholder="Ej. 1535972719589270"
              className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase text-[#87888C] mb-1">
              Access Token (Meta){' '}
              {hasSavedToken && (
                <span className="text-emerald-400 normal-case font-mono">
                  (Guardado: {maskedToken})
                </span>
              )}
            </label>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                value={accessToken}
                onChange={e => setAccessToken(e.target.value)}
                placeholder={
                  hasSavedToken
                    ? 'Dejar vacío para conservar el token guardado...'
                    : 'Pega aquí tu token EAAQ...'
                }
                className="w-full pl-3 pr-9 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
              />
              <button
                type="button"
                onClick={() => setShowToken(s => !s)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#87888C] hover:text-white cursor-pointer"
              >
                {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase text-[#87888C] mb-1">
              App Secret de Meta (Firma HMAC Webhook){' '}
              {hasSavedAppSecret && (
                <span className="text-emerald-400 normal-case font-mono">
                  (Activo: {maskedAppSecret || 'env'})
                </span>
              )}
            </label>
            <input
              type="password"
              value={appSecret}
              onChange={e => setAppSecret(e.target.value)}
              placeholder={
                hasSavedAppSecret
                  ? 'Dejar vacío para conservar el App Secret guardado...'
                  : 'Opcional pero recomendado: Configuración de la app → Básica → Clave secreta'
              }
              className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />
            <p className="text-[10px] text-[#87888C] mt-1">
              Cuando está configurado, CemenQtime valida la firma criptográfica X-Hub-Signature-256 en cada mensaje del webhook.
            </p>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase text-[#87888C] mb-1">
              URL Pública de CemenQtime (HTTPS)
            </label>
            <input
              type="url"
              value={portalUrl}
              onChange={e => setPortalUrl(e.target.value)}
              placeholder="https://tu-dominio.com"
              className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />
            <p className="text-[10px] text-[#87888C] mt-1">
              Se usa para construir los enlaces de checada 1-toque que envía el bot.
            </p>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase text-[#87888C] mb-1">
              Verify Token (Para Webhook de Meta)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={verifyToken}
                onChange={e => setVerifyToken(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-[#A9DFD8]"
              />
              <button
                type="button"
                onClick={() => handleCopy(verifyToken, 'verify')}
                className="px-3 py-2 rounded-xl bg-[#171821] hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedKey === 'verify' ? 'Copiado' : 'Copiar'}
              </button>
            </div>
          </div>
        </div>

        {/* Datos para pegar en Meta Developers Webhook */}
        <div className="p-3.5 rounded-xl bg-[#171821] border border-sky-500/25 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-sky-300 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5" />
              URL de Callback del Webhook (pegar en Meta → WhatsApp → Configuración → Webhook)
            </span>
            <button
              type="button"
              onClick={() => handleCopy(webhookUrl, 'webhook')}
              className="text-[11px] font-bold text-sky-400 hover:underline flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              {copiedKey === 'webhook' ? 'Copiado' : 'Copiar URL'}
            </button>
          </div>
          <code className="block px-3 py-1.5 rounded-lg bg-[#0B0F17] text-xs font-mono text-emerald-300 break-all">
            {webhookUrl}
          </code>
          <p className="text-[11px] text-[#87888C]">
            En Meta Developers, pega esta URL y el <strong>Verify Token</strong> de arriba, haz clic en <strong>Verificar y guardar</strong> y luego suscribe el campo <code className="text-white">messages</code>.
          </p>
        </div>

        {testResult && (
          <div
            className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
              testResult.ok
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-500/15 border-rose-500/35 text-rose-200'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{testResult.message}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={handleTestMeta}
            disabled={isTesting}
            className="px-4 py-2 rounded-xl bg-[#171821] hover:bg-white/10 border border-sky-500/35 text-xs font-bold text-sky-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            {isTesting ? 'Verificando con Meta...' : 'Verificar Credenciales con Meta'}
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#0B0F17] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {isSaving ? 'Guardando...' : 'Guardar Configuración'}
          </button>
        </div>
      </form>

      {/* Enviar mensaje de prueba */}
      <form
        onSubmit={handleSendTestMessage}
        className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-end gap-3"
      >
        <div className="flex-1">
          <label className="block text-[11px] font-bold uppercase text-[#87888C] mb-1">
            Enviar WhatsApp de Prueba (guarda primero tus credenciales)
          </label>
          <input
            type="text"
            value={testPhoneTo}
            onChange={e => setTestPhoneTo(e.target.value)}
            placeholder="Número destino con código de país (ej. 523312345678)"
            className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white"
          />
        </div>
        <button
          type="submit"
          disabled={isSendingTest || !testPhoneTo.trim()}
          className="px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          {isSendingTest ? 'Enviando...' : 'Enviar Prueba'}
        </button>
      </form>

      {/* Geocercas Autorizadas */}
      <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-white flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-[#A9DFD8]" />
              Geocercas Autorizadas ({geofences.length})
            </h3>
            <p className="text-[11px] text-[#87888C]">
              Define ubicaciones con radio en metros (ej. Planta, Sucursal, Obra) y asígnalas a los colaboradores que deban checar únicamente dentro de ese perímetro.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!navigator.geolocation) {
                onShowToast('Tu navegador no soporta geolocalización.', 'error');
                return;
              }
              navigator.geolocation.getCurrentPosition(
                pos => {
                  setGeoLat(pos.coords.latitude.toFixed(6));
                  setGeoLng(pos.coords.longitude.toFixed(6));
                  onShowToast('Coordenadas actuales cargadas.', 'success');
                },
                () => onShowToast('No se pudo obtener tu ubicación actual.', 'error'),
                { enableHighAccuracy: true, timeout: 10000 }
              );
            }}
            className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-white/10 border border-white/10 text-[11px] font-bold text-[#A9DFD8] cursor-pointer"
          >
            Usar mi ubicación actual
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!geoName.trim() || !geoLat.trim() || !geoLng.trim()) return;
            setIsSavingGeo(true);
            try {
              const res = await fetch('/api/whatsapp/geofences', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: geoName.trim(),
                  latitude: Number(geoLat),
                  longitude: Number(geoLng),
                  radiusMeters: Number(geoRadius) || 150,
                }),
              });
              const data = await res.json();
              if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo guardar geocerca.');
              setGeofences(data.geofences || []);
              setGeoName('');
              setGeoLat('');
              setGeoLng('');
              setGeoRadius('150');
              onShowToast(`Geocerca "${data.geofence?.name}" guardada.`, 'success');
            } catch (err) {
              onShowToast(err instanceof Error ? err.message : 'Error guardando geocerca.', 'error');
            } finally {
              setIsSavingGeo(false);
            }
          }}
          className="grid grid-cols-1 sm:grid-cols-5 gap-2"
        >
          <input
            type="text"
            value={geoName}
            onChange={e => setGeoName(e.target.value)}
            placeholder="Nombre (ej. Planta Norte)"
            className="sm:col-span-2 px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white placeholder-[#87888C]"
          />
          <input
            type="text"
            value={geoLat}
            onChange={e => setGeoLat(e.target.value)}
            placeholder="Latitud (ej. 20.659698)"
            className="px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white placeholder-[#87888C]"
          />
          <input
            type="text"
            value={geoLng}
            onChange={e => setGeoLng(e.target.value)}
            placeholder="Longitud (ej. -103.349609)"
            className="px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white placeholder-[#87888C]"
          />
          <div className="flex gap-1.5">
            <input
              type="number"
              min={20}
              max={50000}
              value={geoRadius}
              onChange={e => setGeoRadius(e.target.value)}
              placeholder="Radio (m)"
              title="Radio permitido en metros"
              className="w-24 px-2.5 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white"
            />
            <button
              type="submit"
              disabled={isSavingGeo || !geoName.trim() || !geoLat.trim() || !geoLng.trim()}
              className="flex-1 px-3 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#93cfc7] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-40"
            >
              + Guardar
            </button>
          </div>
        </form>

        {geofences.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
            {geofences.map(g => (
              <div
                key={g.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#171821] border border-white/[0.07] text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-white truncate">{g.name}</div>
                  <div className="text-[10px] font-mono text-[#87888C] truncate">
                    {g.latitude.toFixed(5)}, {g.longitude.toFixed(5)} · Radio {g.radiusMeters} m
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await fetch(`/api/whatsapp/geofences/${encodeURIComponent(g.id)}`, {
                      method: 'DELETE',
                    });
                    const data = await res.json();
                    if (data.ok) {
                      setGeofences(data.geofences || []);
                      if (data.phoneBindings) setPhoneBindings(data.phoneBindings);
                      onShowToast(`Geocerca "${g.name}" eliminada.`, 'info');
                    }
                  }}
                  className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer shrink-0"
                  title="Eliminar geocerca"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Colaboradores autorizados + Registro de mensajes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-white">
                Personal Autorizado en WhatsApp ({bindingsList.length})
              </h3>
              <p className="text-[10px] text-[#87888C]">
                Bloqueo estricto: 1 empleado = 1 número de WhatsApp (solo RH puede desvincular).
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadConfig()}
              disabled={isLoading}
              className="text-xs text-[#A9DFD8] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const targetEmp = employees.find(emp => emp.id === bindEmpId);
              if (!bindEmpId || !bindPhone.trim()) return;
              setIsBinding(true);
              try {
                const res = await fetch('/api/whatsapp/bindings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    employeeId: bindEmpId,
                    phone: bindPhone.trim(),
                    nombre: targetEmp?.nombre,
                    supervisor: targetEmp?.jefe,
                    requireLocation: bindRequireLocation,
                    requirePhoto: bindRequirePhoto,
                    geofenceId: bindGeofenceId || undefined,
                  }),
                });
                const data = await res.json();
                if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo autorizar.');
                setPhoneBindings(data.phoneBindings || {});
                setBindEmpId('');
                setBindPhone('');
                setBindEmpSearch('');
                setBindGeofenceId('');
                onShowToast(
                  `Colaborador ${targetEmp ? targetEmp.nombre : '#' + bindEmpId} dado de alta en Checador WhatsApp.`,
                  'success'
                );
              } catch (err) {
                onShowToast(err instanceof Error ? err.message : 'Error al dar de alta.', 'error');
              } finally {
                setIsBinding(false);
              }
            }}
            className="bg-[#171821] border border-emerald-500/25 rounded-xl p-3 space-y-2"
          >
            <div className="text-[11px] font-bold text-emerald-300 uppercase tracking-wider">
              Dar de Alta Colaborador
            </div>
            <input
              type="text"
              value={bindEmpSearch}
              onChange={e => setBindEmpSearch(e.target.value)}
              placeholder="Filtrar empleado por nombre o número..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#21222D] border border-white/10 text-xs text-white placeholder-[#87888C]"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={bindEmpId}
                onChange={e => {
                  const id = e.target.value;
                  setBindEmpId(id);
                  const found = employees.find(emp => emp.id === id);
                  if (found?.telefono && !bindPhone) setBindPhone(found.telefono);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#21222D] border border-white/10 text-xs text-white"
              >
                <option value="">Seleccionar empleado...</option>
                {employees
                  .filter(emp => {
                    const q = bindEmpSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      emp.nombre.toLowerCase().includes(q) ||
                      String(emp.id).toLowerCase().includes(q)
                    );
                  })
                  .slice(0, 120)
                  .map(emp => (
                    <option key={emp.id} value={emp.id}>
                      #{emp.id} — {emp.nombre}
                    </option>
                  ))}
              </select>
              <input
                type="text"
                value={bindPhone}
                onChange={e => setBindPhone(e.target.value)}
                placeholder="WhatsApp 10 dígitos (ej. 3312345678)"
                className="px-2.5 py-1.5 rounded-lg bg-[#21222D] border border-white/10 text-xs font-mono text-white placeholder-[#87888C]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-slate-200">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bindRequireLocation}
                  onChange={e => setBindRequireLocation(e.target.checked)}
                />
                <span>GPS obligatorio</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bindRequirePhoto}
                  onChange={e => setBindRequirePhoto(e.target.checked)}
                />
                <span>Foto obligatoria</span>
              </label>
              <select
                value={bindGeofenceId}
                onChange={e => setBindGeofenceId(e.target.value)}
                className="ml-auto px-2 py-1 rounded-lg bg-[#21222D] border border-white/10 text-[11px] text-white"
              >
                <option value="">Geocerca: Libre</option>
                {geofences.map(g => (
                  <option key={g.id} value={g.id}>
                    Geocerca: {g.name} ({g.radiusMeters}m)
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={isBinding || !bindEmpId || bindPhone.replace(/\D/g, '').length < 10}
              className="w-full py-1.5 rounded-lg bg-[#A9DFD8] hover:bg-[#93cfc7] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-40"
            >
              {isBinding ? 'Guardando...' : '+ Autorizar para Checar por WhatsApp'}
            </button>
          </form>

          {bindingsList.length === 0 ? (
            <p className="text-xs text-[#87888C] py-3">
              Da de alta colaboradores arriba, o también se vincularán solos la primera vez que escriban su Número de Empleado al bot.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] max-h-72 overflow-y-auto">
              {bindingsList.map(([phoneKey, b]) => {
                const reqLoc = b.requireLocation !== false;
                const reqPhoto = b.requirePhoto !== false;
                const updatePolicy = async (patch: Partial<PhoneBinding>) => {
                  const res = await fetch('/api/whatsapp/bindings', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      employeeId: b.empleadoId,
                      phone: phoneKey,
                      nombre: b.nombre,
                      supervisor: b.supervisor,
                      requireLocation: patch.requireLocation ?? reqLoc,
                      requirePhoto: patch.requirePhoto ?? reqPhoto,
                      geofenceId: patch.geofenceId !== undefined ? patch.geofenceId : b.geofenceId,
                    }),
                  });
                  const data = await res.json();
                  if (data.ok) setPhoneBindings(data.phoneBindings || {});
                };

                return (
                  <div key={phoneKey} className="py-2.5 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">
                          {b.nombre} <span className="text-[#A9DFD8] font-mono">#{b.empleadoId}</span>
                        </div>
                        <div className="text-[11px] text-[#87888C] font-mono">
                          Tel: {phoneKey} · {b.supervisor}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleUnlinkPhone(phoneKey)}
                        className="p-1.5 rounded-lg bg-[#171821] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title="Desvincular teléfono (permite registrar otro número)"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void updatePolicy({ requireLocation: !reqLoc })}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                          reqLoc
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-white/5 text-slate-400 border-white/10'
                        }`}
                      >
                        GPS: {reqLoc ? 'Obligatorio' : 'Opcional'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void updatePolicy({ requirePhoto: !reqPhoto })}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                          reqPhoto
                            ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                            : 'bg-white/5 text-slate-400 border-white/10'
                        }`}
                      >
                        Foto: {reqPhoto ? 'Obligatoria' : 'Opcional'}
                      </button>
                      <select
                        value={b.geofenceId || ''}
                        onChange={e => void updatePolicy({ geofenceId: e.target.value })}
                        className="px-2 py-0.5 rounded bg-[#171821] border border-white/10 text-[10px] text-slate-200"
                      >
                        <option value="">Geocerca: Libre</option>
                        {geofences.map(g => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.radiusMeters}m)
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-3">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-white flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            Actividad en Vivo del Bot ({recentLogs.length})
          </h3>
          {recentLogs.length === 0 ? (
            <p className="text-xs text-[#87888C] py-4">
              Aún no hay mensajes registrados. Aquí verás cada mensaje recibido y enviado por el bot.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto text-[11px]">
              {recentLogs.map(log => (
                <div
                  key={log.id}
                  className="p-2 rounded-lg bg-[#171821] border border-white/[0.05] flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <span
                      className={`inline-block px-1.5 py-0.5 rounded font-bold mr-1.5 ${
                        log.direction === 'in'
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                      }`}
                    >
                      {log.direction === 'in' ? 'IN' : 'OUT'}
                    </span>
                    <span className="font-mono text-slate-400 mr-1.5">{log.phone}</span>
                    <span className="text-slate-200 break-words">{log.text}</span>
                    {log.status && (
                      <div className="text-[10px] text-slate-500 mt-0.5">{log.status}</div>
                    )}
                  </div>
                  <span className="text-[10px] text-slate-500 shrink-0 font-mono">
                    {new Date(log.time).toLocaleTimeString('es-MX', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
