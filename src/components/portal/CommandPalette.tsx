import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  Award,
  Building2,
  Clock,
  Cpu,
  FileSpreadsheet,
  FileText,
  History,
  Home,
  ListChecks,
  MessageCircle,
  Moon,
  Radio,
  Search,
  Send,
  Settings,
  Sun,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { isEmployeeActive, type Employee } from '../../types/attendance';
import { PortalUser, PortalModule, userHasAnyAdminPanelAccess, userHasModuleAccess } from '../../types/portal';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: PortalUser;
  empleadosDB: Record<string, Employee>;
  theme?: 'light' | 'dark';
  onNavigateTab: (tab: string) => void;
  onOpenSchedules: () => void;
  onOpenAssign: () => void;
  onOpenRawPunches: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
}

interface PaletteItem {
  id: string;
  group: 'Módulos' | 'Colaboradores' | 'Acciones Rápidas';
  label: string;
  subtitle?: string;
  keywords?: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  currentUser,
  empleadosDB,
  theme,
  onNavigateTab,
  onOpenSchedules,
  onOpenAssign,
  onOpenRawPunches,
  onOpenSettings,
  onToggleTheme,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [isOpen]);

  const checkAccess = (mod: PortalModule) => userHasModuleAccess(currentUser, mod);
  const isAdminOnly = currentUser.role === 'admin' || currentUser.id === 'user_admin';
  const hasAdminPanel = userHasAnyAdminPanelAccess(currentUser);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const go = (tab: string) => () => {
      onNavigateTab(tab);
      onClose();
    };

    const modules: PaletteItem[] = [
      { id: 'mod_inicio', group: 'Módulos', label: 'Inicio (Bienvenida)', subtitle: 'Resumen general', icon: Home, onSelect: go('inicio'), keywords: 'dashboard home inicio' },
      ...(isAdminOnly
        ? [{ id: 'mod_office', group: 'Módulos' as const, label: 'The Office (En Vivo)', subtitle: 'Monitor de usuarios activos', icon: Radio, onSelect: go('oficina_live'), keywords: 'office vivo online' }]
        : []),
      ...(isAdminOnly || currentUser.role === 'rh'
        ? [{ id: 'mod_wa', group: 'Módulos' as const, label: 'Checador WhatsApp', subtitle: 'Bot, geocercas y checadas de campo', icon: MessageCircle, onSelect: go('checador_whatsapp'), keywords: 'whatsapp bot geocerca gps foto' }]
        : []),
      ...(checkAccess('nomina')
        ? [{ id: 'mod_nomina', group: 'Módulos' as const, label: 'Dispersión de Nómina', subtitle: 'Cargar asistencia y dispersar', icon: Send, onSelect: go('nomina'), keywords: 'nomina dispersion' }]
        : []),
      ...(checkAccess('trabajar_listas')
        ? [{ id: 'mod_listas', group: 'Módulos' as const, label: 'Trabajar Listas', subtitle: 'Validación de equipo', icon: ListChecks, onSelect: go('trabajar_listas'), keywords: 'listas supervisor' }]
        : []),
      ...(checkAccess('empleados') || checkAccess('nomina')
        ? [{ id: 'mod_emp', group: 'Módulos' as const, label: 'Empleados y Listas (Kardex)', subtitle: 'Altas, bajas, Excel Kardex', icon: UserCheck, onSelect: go('empleados'), keywords: 'empleados padron kardex excel bajas' }]
        : []),
      ...(checkAccess('departamentos') || checkAccess('empleados')
        ? [{ id: 'mod_dept', group: 'Módulos' as const, label: 'Departamentos y Gerencias', subtitle: 'Estructura organizacional', icon: Building2, onSelect: go('departamentos'), keywords: 'departamentos gerencias' }]
        : []),
      ...(checkAccess('checadores') || checkAccess('nomina')
        ? [{ id: 'mod_zk', group: 'Módulos' as const, label: 'Relojes Checadores', subtitle: 'ZKTeco ADMS, TCP y Agente LAN', icon: Cpu, onSelect: go('checadores'), keywords: 'relojes biometricos zkteco adms ua860 k40' }]
        : []),
      ...(checkAccess('consulta_asistencias') || checkAccess('nomina') || checkAccess('empleados')
        ? [{ id: 'mod_hist', group: 'Módulos' as const, label: 'Consulta de Asistencias', subtitle: 'Histórico individual y reportes', icon: Clock, onSelect: go('consulta_asistencias'), keywords: 'historico asistencias consulta' }]
        : []),
      ...(checkAccess('semaforo')
        ? [{ id: 'mod_sem', group: 'Módulos' as const, label: 'Semáforo de Nóminas', subtitle: 'Estatus de liberación por supervisor', icon: Activity, onSelect: go('semaforo'), keywords: 'semaforo liberacion' }]
        : []),
      ...(checkAccess('incidencias')
        ? [{ id: 'mod_inc', group: 'Módulos' as const, label: 'Incidencias y Vacaciones', subtitle: 'Permisos, faltas, incapacidades', icon: FileText, onSelect: go('incidencias'), keywords: 'incidencias vacaciones permisos' }]
        : []),
      ...(checkAccess('evaluaciones') || checkAccess('evaluaciones_admin') || checkAccess('calibracion')
        ? [{ id: 'mod_eval', group: 'Módulos' as const, label: 'Evaluaciones Anuales', subtitle: 'Competencias y calibración salarial', icon: Award, onSelect: go('evaluaciones'), keywords: 'evaluaciones calibracion' }]
        : []),
      ...(checkAccess('contpaqi')
        ? [{ id: 'mod_contpaqi', group: 'Módulos' as const, label: 'CONTPAQi® Nóminas', subtitle: 'Exportación de prenómina', icon: FileSpreadsheet, onSelect: go('contpaqi'), keywords: 'contpaqi exportar nomina' }]
        : []),
      ...(hasAdminPanel
        ? [{ id: 'mod_users', group: 'Módulos' as const, label: 'Usuarios, Auditoría y Respaldos', subtitle: 'Permisos, SMTP, logs y backup', icon: Users, onSelect: go('usuarios'), keywords: 'usuarios permisos auditoria respaldo smtp' }]
        : []),
    ];

    const actions: PaletteItem[] = [
      {
        id: 'act_theme',
        group: 'Acciones Rápidas',
        label: theme === 'dark' ? 'Cambiar a Modo Claro' : 'Cambiar a Modo Oscuro',
        subtitle: 'Tema visual de la interfaz',
        keywords: 'tema oscuro claro dark light',
        icon: theme === 'dark' ? Sun : Moon,
        onSelect: () => {
          onToggleTheme();
          onClose();
        },
      },
      ...(checkAccess('nomina')
        ? [
            {
              id: 'act_schedules',
              group: 'Acciones Rápidas' as const,
              label: 'Abrir Catálogo de Horarios',
              subtitle: 'Turnos y tolerancias',
              keywords: 'horarios turnos',
              icon: Clock,
              onSelect: () => {
                onOpenSchedules();
                onClose();
              },
            },
            {
              id: 'act_assign',
              group: 'Acciones Rápidas' as const,
              label: 'Asignar Turno a Empleados',
              subtitle: 'Asignación masiva o individual',
              keywords: 'asignar turno',
              icon: UserCheck,
              onSelect: () => {
                onOpenAssign();
                onClose();
              },
            },
            {
              id: 'act_raw',
              group: 'Acciones Rápidas' as const,
              label: 'Ver Checadas Crudas',
              subtitle: 'Registros sin procesar',
              keywords: 'checadas crudas reloj',
              icon: History,
              onSelect: () => {
                onOpenRawPunches();
                onClose();
              },
            },
          ]
        : []),
      ...(hasAdminPanel
        ? [
            {
              id: 'act_settings',
              group: 'Acciones Rápidas' as const,
              label: 'Abrir Configuración General',
              subtitle: 'Parámetros globales del portal',
              keywords: 'configuracion ajustes settings',
              icon: Settings,
              onSelect: () => {
                onOpenSettings();
                onClose();
              },
            },
          ]
        : []),
    ];

    // Empleados (solo cuando el usuario escribe al menos 2 caracteres para mantener la lista rápida y limpia)
    const employeeMatches: PaletteItem[] = [];
    if (q.length >= 2) {
      const allEmps = Object.values(empleadosDB || {});
      for (const emp of allEmps) {
        if (!emp) continue;
        const haystack = `${emp.id || ''} ${emp.nombre || ''} ${emp.puesto || ''} ${emp.jefe || ''}`.toLowerCase();
        if (haystack.includes(q)) {
          employeeMatches.push({
            id: `emp_${emp.id}`,
            group: 'Colaboradores',
            label: `${emp.id} — ${emp.nombre}`,
            subtitle: [emp.puesto, emp.jefe, !isEmployeeActive(emp) ? 'BAJA' : 'Activo']
              .filter(Boolean)
              .join(' · '),
            icon: UserCheck,
            onSelect: () => {
              onNavigateTab(checkAccess('empleados') || checkAccess('nomina') ? 'empleados' : 'consulta_asistencias');
              onClose();
            },
          });
          if (employeeMatches.length >= 6) break;
        }
      }
    }

    const filterList = (list: PaletteItem[]) => {
      if (!q) return list;
      return list.filter(item =>
        `${item.label} ${item.subtitle || ''} ${item.keywords || ''}`.toLowerCase().includes(q)
      );
    };

    return [...filterList(modules), ...employeeMatches, ...filterList(actions)];
  }, [
    query,
    currentUser,
    empleadosDB,
    theme,
    onNavigateTab,
    onClose,
    onOpenSchedules,
    onOpenAssign,
    onOpenRawPunches,
    onOpenSettings,
    onToggleTheme,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, items.length]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(prev => (items.length ? (prev + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(prev => (items.length ? (prev - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[selectedIndex]) {
        e.preventDefault();
        items[selectedIndex].onSelect();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, items, selectedIndex, onClose]);

  const grouped = useMemo(() => {
    const map = new Map<PaletteItem['group'], Array<{ item: PaletteItem; flatIdx: number }>>();
    items.forEach((item, flatIdx) => {
      const arr = map.get(item.group) || [];
      arr.push({ item, flatIdx });
      map.set(item.group, arr);
    });
    return Array.from(map.entries());
  }, [items]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: -10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -6 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={e => e.stopPropagation()}
            className="ground-inverse w-full max-w-xl rounded-2xl bg-[#141824] border border-white/15 shadow-2xl overflow-hidden text-slate-100"
          >
            {/* Input superior */}
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/10">
              <Search className="w-4 h-4 text-emerald-400 shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Ir a un módulo, acción o buscar empleado (ej. 00615, relojes, whatsapp)..."
                className="flex-1 bg-transparent text-sm text-white placeholder-slate-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                title="Cerrar (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Resultados */}
            <div className="max-h-[55vh] overflow-y-auto p-2 space-y-3">
              {grouped.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  Sin resultados para "<span className="text-slate-200 font-semibold">{query}</span>".
                </div>
              ) : (
                grouped.map(([groupName, entries]) => (
                  <div key={groupName}>
                    <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-widest text-slate-400/80">
                      {groupName}
                    </div>
                    <div className="space-y-0.5">
                      {entries.map(({ item, flatIdx }) => {
                        const Icon = item.icon;
                        const active = flatIdx === selectedIndex;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => setSelectedIndex(flatIdx)}
                            onClick={item.onSelect}
                            className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                              active
                                ? 'bg-emerald-500/20 text-white border border-emerald-500/30'
                                : 'text-slate-300 hover:bg-white/[0.05] border border-transparent'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div
                                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                                  active ? 'bg-emerald-500/25 text-emerald-300' : 'bg-white/[0.05] text-slate-400'
                                }`}
                              >
                                <Icon className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-bold truncate">{item.label}</div>
                                {item.subtitle && (
                                  <div className="text-[11px] text-slate-400 truncate">{item.subtitle}</div>
                                )}
                              </div>
                            </div>
                            {active && (
                              <span className="text-[10px] font-mono font-bold text-emerald-300 shrink-0">
                                Enter ↵
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Pie con atajos */}
            <div className="px-4 py-2.5 border-t border-white/10 bg-black/20 flex items-center justify-between text-[10px] text-slate-400">
              <div className="flex items-center gap-3">
                <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono text-slate-200">↑↓</kbd> navegar</span>
                <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono text-slate-200">Enter</kbd> abrir</span>
                <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono text-slate-200">Esc</kbd> cerrar</span>
              </div>
              <span className="font-mono text-emerald-400/90">CemenQtime ⌘K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
