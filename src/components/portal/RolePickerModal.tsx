/**
 * Selector de Rol al iniciar sesión para usuarios con múltiples roles asignados
 * (ej. Administrador + Supervisor, o RH + Supervisor).
 */

import React, { useState } from 'react';
import { Briefcase, LogOut, Shield, Users } from 'lucide-react';
import type { PortalUser, UserRole } from '../../types/portal';

interface RolePickerModalProps {
  user: PortalUser;
  availableRoles: UserRole[];
  onSelectRole: (role: UserRole) => Promise<void>;
  onLogout: () => void;
}

const ROLE_META: Record<
  UserRole,
  { title: string; subtitle: string; badge: string; icon: React.ComponentType<{ className?: string }> }
> = {
  admin: {
    title: 'Administrador General',
    subtitle: 'Control total del sistema, usuarios, biométricos, respaldos y auditoría.',
    badge: 'Acceso Total',
    icon: Shield,
  },
  rh: {
    title: 'Recursos Humanos / Nóminas',
    subtitle: 'Dispersión semanal, padrón de empleados, incidencias, CONTPAQi y evaluaciones.',
    badge: 'Operación RH',
    icon: Briefcase,
  },
  supervisor: {
    title: 'Supervisor de Listas',
    subtitle: 'Trabajar listas asignadas, autorizar tiempos extras, liberar nómina y evaluar equipo.',
    badge: 'Operación Campo',
    icon: Users,
  },
};

export const RolePickerModal: React.FC<RolePickerModalProps> = ({
  user,
  availableRoles,
  onSelectRole,
  onLogout,
}) => {
  const [busyRole, setBusyRole] = useState<UserRole | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleChoose = async (role: UserRole) => {
    setBusyRole(role);
    setError(null);
    try {
      await onSelectRole(role);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo seleccionar el rol.');
      setBusyRole(null);
    }
  };

  return (
    <div className="ground-inverse fixed inset-0 z-[195] bg-[#0F111A]/95 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#181B26] border border-white/[0.1] shadow-2xl p-6 space-y-5 text-slate-100">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-teal-300">
              Usuario Multi-Rol
            </span>
            <h2 className="text-lg font-extrabold text-white mt-0.5">
              Hola, {user.name}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Tienes varios perfiles asignados. Elige con cuál rol deseas trabajar en esta sesión:
            </p>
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

        {error && (
          <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold">
            {error}
          </div>
        )}

        <div className="space-y-2.5">
          {availableRoles.map((role) => {
            const meta = ROLE_META[role];
            const Icon = meta.icon;
            const isLoading = busyRole === role;
            return (
              <button
                key={role}
                type="button"
                disabled={busyRole !== null}
                onClick={() => void handleChoose(role)}
                className="w-full p-4 rounded-xl bg-[#21222D] hover:bg-[#282A38] border border-white/[0.08] hover:border-teal-400/45 text-left flex items-center gap-4 transition-all cursor-pointer disabled:opacity-50"
              >
                <div className="w-11 h-11 rounded-xl bg-teal-500/15 border border-teal-400/25 flex items-center justify-center text-teal-300 shrink-0">
                  <Icon className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">{meta.title}</span>
                    <span className="px-2 py-0.5 rounded-full text-[9px] font-bold uppercase bg-white/[0.06] text-slate-300">
                      {meta.badge}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">{meta.subtitle}</p>
                </div>
                <span className="text-xs font-bold text-teal-300 shrink-0">
                  {isLoading ? 'Entrando...' : 'Entrar →'}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
