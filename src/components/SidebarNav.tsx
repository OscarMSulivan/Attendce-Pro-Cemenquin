/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Home,
  Activity,
  FileText,
  FileSpreadsheet,
  Clock,
  UserCheck,
  History,
  Users,
  Settings,
  LogOut,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Laptop,
  Download,
  Upload,
  Calendar,
  Send,
  ListChecks,
  Radio,
  MessageCircle,
  X,
  Award,
  Building2,
  Cpu,
  Search,
  Database,
} from 'lucide-react';
import {
  UserRole,
  PortalUser,
  PortalModule,
  userHasModuleAccess,
  userHasAnyAdminPanelAccess,
} from '../types/portal';

const MysqlMigrationModal = React.lazy(() =>
  import('./portal/MysqlMigrationModal').then((m) => ({ default: m.MysqlMigrationModal }))
);

interface SidebarNavProps {
  activeTab: string;
  onTabChange: (tab: string) => void;
  userRole: UserRole;
  currentUser?: PortalUser;
  pendingIncidentsCount: number;
  pendingReleasesCount: number;
  pendingEvaluationsCount?: number;
  onlineUsersCount?: number;
  onOpenSchedules: () => void;
  onOpenAssign: () => void;
  onOpenRawPunches: () => void;
  onOpenOvertimeConfig?: () => void;
  onOpenSettings: () => void;
  onDownloadPortable: () => void;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onLogout: () => void;
  hasEmployees: boolean;
  hasEvents: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onOpenCommandPalette?: () => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({
  activeTab,
  onTabChange,
  userRole,
  currentUser,
  pendingIncidentsCount,
  pendingReleasesCount,
  pendingEvaluationsCount = 0,
  onlineUsersCount = 0,
  onOpenSchedules,
  onOpenAssign,
  onOpenRawPunches,
  onOpenOvertimeConfig,
  onOpenSettings,
  onDownloadPortable,
  onExportBackup,
  onImportBackup,
  onLogout,
  hasEmployees,
  hasEvents,
  mobileOpen = false,
  onCloseMobile,
  onOpenCommandPalette,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [systemOpen, setSystemOpen] = useState(true);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [isMysqlMigrationOpen, setIsMysqlMigrationOpen] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const isSupervisor = userRole === 'supervisor';
  const isAdminOnly = userRole === 'admin' || currentUser?.id === 'user_admin';
  const isLocalFile = typeof window !== 'undefined' && window.location.protocol === 'file:';

  const handleAction = (fn: () => void) => {
    fn();
    if (onCloseMobile) onCloseMobile();
  };

  const checkAccess = (mod: PortalModule) => {
    if (!currentUser) return true;
    return userHasModuleAccess(currentUser, mod);
  };

  const hasAdminPanelAccess = !currentUser || userHasAnyAdminPanelAccess(currentUser);
  const adminTabLabel = checkAccess('usuarios') ? 'Usuarios y Permisos' : 'Tiempo Límite y SMTP';

  const primaryItems = [
    // 1. Operación Semanal
    {
      id: 'inicio',
      section: 'Operación Semanal',
      label: 'Inicio',
      icon: Home,
      onClick: () => handleAction(() => onTabChange('inicio')),
      isActive: activeTab === 'inicio',
      badge: 0,
      badgeLive: false,
      show: true,
    },
    {
      id: 'nomina',
      section: 'Operación Semanal',
      label: 'Dispersión de Nómina',
      icon: Send,
      onClick: () => handleAction(() => onTabChange('nomina')),
      isActive: activeTab === 'nomina',
      badge: 0,
      badgeLive: false,
      show: checkAccess('nomina'),
    },
    {
      id: 'trabajar_listas',
      section: 'Operación Semanal',
      label: 'Trabajar Listas',
      icon: ListChecks,
      onClick: () => handleAction(() => onTabChange('trabajar_listas')),
      isActive: activeTab === 'trabajar_listas',
      badge: 0,
      badgeLive: false,
      show: checkAccess('trabajar_listas'),
    },
    {
      id: 'semaforo',
      section: 'Operación Semanal',
      label: 'Semáforo',
      icon: Activity,
      onClick: () => handleAction(() => onTabChange('semaforo')),
      isActive: activeTab === 'semaforo',
      badge: pendingReleasesCount,
      badgeLive: false,
      show: checkAccess('semaforo'),
    },
    {
      id: 'incidencias',
      section: 'Operación Semanal',
      label: isSupervisor && !checkAccess('nomina') ? 'Mis Solicitudes' : 'Incidencias',
      icon: FileText,
      onClick: () => handleAction(() => onTabChange('incidencias')),
      isActive: activeTab === 'incidencias',
      badge: pendingIncidentsCount,
      badgeLive: false,
      show: checkAccess('incidencias'),
    },
    // 2. Asistencia y Personal
    {
      id: 'consulta_asistencias',
      section: 'Asistencia y Personal',
      label: 'Consulta Asistencias',
      icon: Calendar,
      onClick: () => handleAction(() => onTabChange('consulta_asistencias')),
      isActive: activeTab === 'consulta_asistencias',
      badge: 0,
      badgeLive: false,
      show: checkAccess('consulta_asistencias') || checkAccess('nomina') || checkAccess('empleados'),
    },
    {
      id: 'empleados',
      section: 'Asistencia y Personal',
      label: 'Empleados y Listas',
      icon: Users,
      onClick: () => handleAction(() => onTabChange('empleados')),
      isActive: activeTab === 'empleados',
      badge: 0,
      badgeLive: false,
      show: checkAccess('empleados') || checkAccess('nomina'),
    },
    {
      id: 'checadores',
      section: 'Asistencia y Personal',
      label: 'Relojes Checadores',
      icon: Cpu,
      onClick: () => handleAction(() => onTabChange('checadores')),
      isActive: activeTab === 'checadores',
      badge: 0,
      badgeLive: false,
      show: checkAccess('checadores') || checkAccess('nomina'),
    },
    {
      id: 'checador_whatsapp',
      section: 'Asistencia y Personal',
      label: 'Checador WhatsApp',
      icon: MessageCircle,
      onClick: () => handleAction(() => onTabChange('checador_whatsapp')),
      isActive: activeTab === 'checador_whatsapp',
      badge: 0,
      badgeLive: false,
      show: isAdminOnly || currentUser?.role === 'rh',
    },
    {
      id: 'evaluaciones',
      section: 'Asistencia y Personal',
      label:
        !checkAccess('evaluaciones') &&
        !checkAccess('evaluaciones_admin') &&
        checkAccess('calibracion')
          ? 'Calibración Salarial'
          : 'Evaluaciones Anuales',
      icon: Award,
      onClick: () => handleAction(() => onTabChange('evaluaciones')),
      isActive: activeTab === 'evaluaciones',
      badge: pendingEvaluationsCount,
      badgeLive: false,
      show:
        checkAccess('evaluaciones') ||
        checkAccess('evaluaciones_admin') ||
        checkAccess('calibracion'),
    },
    // 3. Sistema
    {
      id: 'contpaqi',
      section: 'Sistema',
      label: 'CONTPAQi® Nóminas',
      icon: FileSpreadsheet,
      onClick: () => handleAction(() => onTabChange('contpaqi')),
      isActive: activeTab === 'contpaqi',
      badge: 0,
      badgeLive: false,
      show: checkAccess('contpaqi'),
    },
    {
      id: 'departamentos',
      section: 'Sistema',
      label: 'Departamentos',
      icon: Building2,
      onClick: () => handleAction(() => onTabChange('departamentos')),
      isActive: activeTab === 'departamentos',
      badge: 0,
      badgeLive: false,
      show: checkAccess('departamentos') || checkAccess('empleados'),
    },
    {
      id: 'usuarios',
      section: 'Sistema',
      label: adminTabLabel,
      icon: Users,
      onClick: () => handleAction(() => onTabChange('usuarios')),
      isActive: activeTab === 'usuarios',
      badge: 0,
      badgeLive: false,
      show: hasAdminPanelAccess,
    },
    {
      id: 'oficina_live',
      section: 'Sistema',
      label: 'The Office (En Vivo)',
      icon: Radio,
      onClick: () => handleAction(() => onTabChange('oficina_live')),
      isActive: activeTab === 'oficina_live',
      badge: onlineUsersCount,
      badgeLive: true,
      show: isAdminOnly,
    },
  ].filter(item => item.show);

  const groupedSections = (() => {
    const map = new Map<string, typeof primaryItems>();
    for (const item of primaryItems) {
      const list = map.get(item.section) || [];
      list.push(item);
      map.set(item.section, list);
    }
    return Array.from(map.entries());
  })();

  const canAccessBackupAndPortable =
    !currentUser ||
    currentUser.role === 'admin' ||
    checkAccess('usuarios') ||
    hasAdminPanelAccess;

  const toolItems = [
    {
      id: 'horarios',
      label: 'Catálogo de Horarios',
      icon: Clock,
      onClick: () => handleAction(onOpenSchedules),
      disabled: false,
      show: checkAccess('nomina'),
    },
    {
      id: 'asignar',
      label: 'Asignar Turno',
      icon: UserCheck,
      onClick: () => handleAction(onOpenAssign),
      disabled: !hasEmployees,
      show: checkAccess('nomina'),
    },
    {
      id: 'crudas',
      label: 'Checadas Crudas',
      icon: History,
      onClick: () => handleAction(onOpenRawPunches),
      disabled: !hasEvents,
      show: checkAccess('nomina'),
    },
    {
      id: 'tiempo_extra',
      label: 'Reglas Tiempo Extra',
      icon: Clock,
      onClick: () =>
        handleAction(() => (onOpenOvertimeConfig ? onOpenOvertimeConfig() : onOpenSettings())),
      disabled: false,
      show: checkAccess('tiempo_extra'),
    },
    {
      id: 'ajustes',
      label: 'Configuración General',
      icon: Settings,
      onClick: () => handleAction(onOpenSettings),
      disabled: false,
      show: hasAdminPanelAccess,
    },
  ].filter(item => item.show);

  const userInitials = (currentUser?.name || 'CQ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(p => p[0])
    .join('')
    .toUpperCase();

  const roleLabel =
    userRole === 'admin' ? 'Administrador' : userRole === 'rh' ? 'RH / Nóminas' : 'Supervisor';

  const renderSidebarContent = (isMobileDrawer: boolean) => {
    const isCompact = !isMobileDrawer && collapsed;

    return (
      <>
        {/* Brand Header */}
        <div className="h-[58px] px-3.5 flex items-center justify-between border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0a1e5e] p-0.5 border border-white/15 flex items-center justify-center shrink-0 overflow-hidden">
              <img
                src="/assets/aistudio/623410255_1517285780403715_965041871524205859_n_cf013194.jpg"
                alt="Cemenquin"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover rounded-[6px]"
              />
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <span className="text-sm font-bold tracking-tight text-white block leading-none truncate">
                  Cemen<span className="text-[#A9DFD8]">Qtime</span>
                </span>
                <span className="text-[10px] font-medium text-[#87888C] block mt-1 truncate">
                  Recursos Humanos
                </span>
              </div>
            )}
          </div>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              className="w-7 h-7 rounded-md bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-[#87888C] hover:text-white flex items-center justify-center cursor-pointer shrink-0"
              title="Cerrar menú"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="w-7 h-7 rounded-md bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-[#87888C] hover:text-white flex items-center justify-center cursor-pointer shrink-0"
              title={collapsed ? 'Expandir menú lateral' : 'Compactar menú lateral'}
            >
              {collapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronLeft className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>

        {/* Buscador Rápido (Ctrl+K) */}
        {onOpenCommandPalette && (
          <div className="px-3 pt-3 pb-1 shrink-0">
            <button
              type="button"
              onClick={() => handleAction(onOpenCommandPalette)}
              title="Búsqueda rápida (Ctrl+K)"
              className={`w-full flex items-center ${
                isCompact ? 'justify-center px-2' : 'justify-between px-2.5'
              } py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-[#87888C] hover:text-white text-xs transition-colors cursor-pointer`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Search className="w-3.5 h-3.5 text-[#A9DFD8] shrink-0" />
                {!isCompact && <span className="truncate">Buscar rápido…</span>}
              </span>
              {!isCompact && (
                <kbd className="px-1.5 py-0.5 rounded bg-[#21222D] border border-white/[0.1] text-[10px] font-mono text-[#87888C] shrink-0">
                  Ctrl K
                </kbd>
              )}
            </button>
          </div>
        )}

        {/* Navegación en 3 grupos limpios */}
        <nav className="flex-1 overflow-y-auto py-3 px-2.5 space-y-3.5">
          {groupedSections.map(([sectionTitle, sectionItems]) => {
            const isSystemGroup = sectionTitle === 'Sistema';
            const isOpen = !isSystemGroup || systemOpen || isCompact;

            return (
              <div key={sectionTitle} className="space-y-0.5">
                {!isCompact && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isSystemGroup) setSystemOpen(prev => !prev);
                    }}
                    className={`w-full px-2.5 pb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#87888C] ${
                      isSystemGroup ? 'cursor-pointer hover:text-white' : 'cursor-default'
                    }`}
                  >
                    <span>{sectionTitle}</span>
                    {isSystemGroup && (
                      <ChevronDown
                        className={`w-3 h-3 transition-transform ${systemOpen ? '' : '-rotate-90'}`}
                      />
                    )}
                  </button>
                )}

                {isOpen &&
                  sectionItems.map(item => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={item.onClick}
                        title={isCompact ? item.label : undefined}
                        className={`relative w-full flex items-center ${
                          isCompact ? 'justify-center px-2' : 'justify-between px-2.5'
                        } py-2 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                          item.isActive
                            ? 'bg-[#A9DFD8]/15 text-[#A9DFD8] font-bold'
                            : 'text-slate-300 hover:text-white hover:bg-[#171821] font-medium'
                        }`}
                      >
                        {item.isActive && (
                          <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-[#A9DFD8]" />
                        )}
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`w-4 h-4 shrink-0 ${
                              item.isActive ? 'text-[#A9DFD8]' : 'text-[#87888C]'
                            }`}
                          />
                          {!isCompact && <span className="truncate">{item.label}</span>}
                        </div>
                        {!isCompact && item.badge > 0 && (
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono tabular-nums border ${
                              item.badgeLive
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            );
          })}

          {/* Herramientas colapsables para mantener el menú sin ruido */}
          {(toolItems.length > 0 || canAccessBackupAndPortable) && (
            <div className="pt-2.5 border-t border-white/[0.08] space-y-1">
              {!isCompact && (
                <button
                  type="button"
                  onClick={() => setToolsOpen(prev => !prev)}
                  className="w-full px-2.5 py-1 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#87888C] hover:text-white cursor-pointer"
                >
                  <span>Herramientas y Respaldo</span>
                  <ChevronDown
                    className={`w-3 h-3 transition-transform ${toolsOpen ? '' : '-rotate-90'}`}
                  />
                </button>
              )}

              {(toolsOpen || isCompact) && (
                <div className="space-y-0.5">
                  {toolItems.map(item => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={item.onClick}
                        disabled={item.disabled}
                        title={isCompact ? item.label : undefined}
                        className={`w-full flex items-center ${
                          isCompact ? 'justify-center px-2' : 'gap-2.5 px-2.5'
                        } py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-[#171821] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0 text-[#87888C]" />
                        {!isCompact && <span className="truncate">{item.label}</span>}
                      </button>
                    );
                  })}

                  {isAdminOnly && !isLocalFile && (
                    <button
                      type="button"
                      onClick={() => handleAction(() => setIsMysqlMigrationOpen(true))}
                      title="Migrar datos selectivamente de JSON a MySQL"
                      className={`w-full flex items-center ${
                        isCompact ? 'justify-center px-2' : 'gap-2.5 px-2.5'
                      } py-2 rounded-lg text-xs font-semibold text-teal-400 hover:bg-teal-500/10 transition-colors cursor-pointer`}
                    >
                      <Database className="w-3.5 h-3.5 shrink-0 text-teal-400" />
                      {!isCompact && <span className="truncate">Migrar JSON → MySQL</span>}
                    </button>
                  )}

                  {canAccessBackupAndPortable && !isLocalFile && (
                    <button
                      type="button"
                      onClick={() => handleAction(onDownloadPortable)}
                      title="Descargar versión HTML Portable"
                      className={`w-full flex items-center ${
                        isCompact ? 'justify-center px-2' : 'gap-2.5 px-2.5'
                      } py-2 rounded-lg text-xs font-medium text-[#A9DFD8] hover:bg-[#A9DFD8]/10 transition-colors cursor-pointer`}
                    >
                      <Laptop className="w-3.5 h-3.5 shrink-0 text-[#A9DFD8]" />
                      {!isCompact && <span className="truncate">HTML Portable</span>}
                    </button>
                  )}

                  {canAccessBackupAndPortable && !isCompact && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1.5 px-1">
                      <button
                        type="button"
                        onClick={() => handleAction(onExportBackup)}
                        className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-md bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-slate-300 hover:text-white text-[11px] font-semibold cursor-pointer"
                        title="Exportar respaldo JSON"
                      >
                        <Download className="w-3 h-3" />
                        <span>Respaldo</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-md bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-slate-300 hover:text-white text-[11px] font-semibold cursor-pointer"
                        title="Importar respaldo JSON"
                      >
                        <Upload className="w-3 h-3" />
                        <span>Restaurar</span>
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".json"
                        className="hidden"
                        onChange={e => {
                          const file = e.target.files?.[0];
                          if (file) {
                            onImportBackup(file);
                            e.target.value = '';
                            if (onCloseMobile) onCloseMobile();
                          }
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Pie de usuario unificado */}
        <div className="p-2.5 border-t border-white/[0.08] shrink-0 flex items-center justify-between gap-2">
          <div className={`flex items-center gap-2.5 min-w-0 ${isCompact ? 'justify-center w-full' : ''}`}>
            <div
              className="w-8 h-8 rounded-lg bg-[#A9DFD8]/15 border border-[#A9DFD8]/30 text-[#A9DFD8] text-[11px] font-bold flex items-center justify-center shrink-0"
              title={currentUser?.name}
            >
              {userInitials}
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <div className="text-xs font-bold text-white truncate">
                  {currentUser?.name || 'Usuario'}
                </div>
                <div className="text-[10px] text-[#87888C] truncate">{roleLabel}</div>
              </div>
            )}
          </div>

          {!isCompact && (
            <button
              type="button"
              onClick={() => handleAction(onLogout)}
              title="Cerrar sesión"
              className="w-7 h-7 rounded-md bg-[#171821] hover:bg-rose-500/15 border border-white/[0.08] text-[#87888C] hover:text-rose-400 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </>
    );
  };

  return (
    <>
      {/* Desktop Sticky Left Sidebar (adaptado a Modo Claro y Modo Oscuro) */}
      <aside
        className={`no-print hidden lg:flex flex-col shrink-0 bg-[#21222D] border-r border-white/[0.08] select-none transition-all duration-200 sticky top-0 h-screen z-40 ${
          collapsed ? 'w-[64px]' : 'w-[248px]'
        }`}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile / Tablet Drawer Overlay */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="no-print fixed inset-0 z-50 lg:hidden flex">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={onCloseMobile}
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
              className="relative w-64 max-w-[82vw] bg-[#21222D] border-r border-white/[0.08] h-full flex flex-col z-10 shadow-2xl"
            >
              {renderSidebarContent(true)}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {isAdminOnly && isMysqlMigrationOpen && (
        <React.Suspense fallback={null}>
          <MysqlMigrationModal
            isOpen={isMysqlMigrationOpen}
            onClose={() => setIsMysqlMigrationOpen(false)}
            onMigrationComplete={() => {
              // Recargar la vista para hidratar en UI todos los registros recién migrados a MySQL
              window.setTimeout(() => window.location.reload(), 900);
            }}
          />
        </React.Suspense>
      )}
    </>
  );
};
