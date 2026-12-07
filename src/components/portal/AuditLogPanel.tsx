import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search, ShieldCheck } from 'lucide-react';

interface AuditEventRow {
  id: string;
  ts: string;
  category: string;
  action: string;
  actorName?: string;
  actorRole?: string;
  ip?: string;
  summary: string;
}

const CATEGORY_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'auth', label: 'Accesos' },
  { id: 'users', label: 'Usuarios' },
  { id: 'salaries', label: 'Sueldos' },
  { id: 'payroll', label: 'Nómina' },
  { id: 'incidents', label: 'Incidencias' },
  { id: 'biometric', label: 'Checadores' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'system', label: 'Sistema' },
];

const CATEGORY_BADGE: Record<string, string> = {
  auth: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  users: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  salaries: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  payroll: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  incidents: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  biometric: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  whatsapp: 'bg-green-500/15 text-green-300 border-green-500/30',
  system: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
};

export const AuditLogPanel: React.FC = () => {
  const [events, setEvents] = useState<AuditEventRow[]>([]);
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: '250' });
      if (category && category !== 'all') qs.set('category', category);
      if (search.trim()) qs.set('search', search.trim());
      const res = await fetch(`/api/audit/logs?${qs.toString()}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo cargar la bitácora de auditoría.');
      }
      setEvents(Array.isArray(data.events) ? data.events : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de conexión.');
    } finally {
      setLoading(false);
    }
  }, [category, search]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-4">
      <div className="bg-[#21222D] border border-white/10 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">Bitácora de Auditoría Inmutable</h3>
              <p className="text-xs text-[#87888C]">
                Registro solo-lectura en servidor (<code className="text-[#A9DFD8]">data/audit_log.jsonl</code>) de accesos, sueldos, calibración, incidencias y nómina.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-[#171821] hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 mb-3">
          {CATEGORY_OPTIONS.map(opt => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setCategory(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                category === opt.id
                  ? 'bg-[#A9DFD8] text-[#171821] border-[#A9DFD8]'
                  : 'bg-[#171821] text-slate-300 border-white/10 hover:border-white/25'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-[#87888C] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar por usuario, empleado, acción, sueldo o dirección IP..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white placeholder-[#87888C] focus:outline-none focus:border-[#A9DFD8]"
          />
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="bg-[#21222D] border border-white/10 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#171821] text-[#87888C] uppercase text-[10px] tracking-wider border-b border-white/10">
              <tr>
                <th className="py-2.5 px-3">Fecha / Hora</th>
                <th className="py-2.5 px-3">Módulo</th>
                <th className="py-2.5 px-3">Usuario</th>
                <th className="py-2.5 px-3">Evento</th>
                <th className="py-2.5 px-3">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading && events.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-[#87888C]">
                    Cargando bitácora...
                  </td>
                </tr>
              ) : events.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-[#87888C]">
                    Sin eventos registrados con los filtros actuales.
                  </td>
                </tr>
              ) : (
                events.map(ev => (
                  <tr key={ev.id} className="hover:bg-white/[0.03]">
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                      {new Date(ev.ts).toLocaleString('es-MX')}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${
                          CATEGORY_BADGE[ev.category] || CATEGORY_BADGE.system
                        }`}
                      >
                        {ev.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-200 whitespace-nowrap">
                      {ev.actorName || 'Sistema'}
                      {ev.actorRole && (
                        <span className="ml-1.5 text-[10px] text-[#87888C] uppercase">
                          ({ev.actorRole})
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-white">{ev.summary}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[#87888C] whitespace-nowrap">
                      {ev.ip || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
