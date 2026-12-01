import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Crown,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { Employee } from '../../types/attendance';
import {
  getGerentesFromUsers,
  type DepartmentRecord,
  type PortalUser,
} from '../../types/portal';

interface DepartmentsCatalogViewProps {
  departments: DepartmentRecord[];
  portalUsers: PortalUser[];
  empleadosDB: Record<string, Employee>;
  onSaveDepartments: (next: DepartmentRecord[]) => void;
  onNavigateToUsers?: () => void;
  onShowToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

function normalizeDeptKey(name: string | undefined | null): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

export const DepartmentsCatalogView: React.FC<DepartmentsCatalogViewProps> = ({
  departments,
  portalUsers,
  empleadosDB,
  onSaveDepartments,
  onNavigateToUsers,
  onShowToast,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'asignados' | 'sin_gerente'>('todos');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deptName, setDeptName] = useState('');
  const [deptGerenteId, setDeptGerenteId] = useState('');
  const [deptDesc, setDeptDesc] = useState('');

  const gerentes = useMemo(() => getGerentesFromUsers(portalUsers), [portalUsers]);
  const gerenteById = useMemo(() => {
    const map = new Map<string, PortalUser>();
    gerentes.forEach(g => map.set(g.id, g));
    return map;
  }, [gerentes]);

  const activeEmployees = useMemo(
    () =>
      Object.values(empleadosDB || {}).filter(
        e => e && (e.status || 'activo') !== 'inactivo'
      ),
    [empleadosDB]
  );

  // Conteo de empleados activos por departamento normalizado
  const empCountByDept = useMemo(() => {
    const map = new Map<string, number>();
    activeEmployees.forEach(emp => {
      const k = normalizeDeptKey(emp.departamento);
      if (!k) return;
      map.set(k, (map.get(k) || 0) + 1);
    });
    return map;
  }, [activeEmployees]);

  // Resumen por Gerente
  const managerCards = useMemo(() => {
    return gerentes.map(g => {
      const myDepts = departments
        .filter(d => d.gerenteUserId === g.id)
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
      const totalEmps = myDepts.reduce(
        (acc, d) => acc + (empCountByDept.get(normalizeDeptKey(d.nombre)) || 0),
        0
      );
      return {
        gerente: g,
        gerenciaLabel: g.gerenciaNombre?.trim() || g.name,
        departments: myDepts,
        totalEmployees: totalEmps,
      };
    });
  }, [gerentes, departments, empCountByDept]);

  const sortedDepartments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...departments]
      .filter(d => {
        const hasGerente = Boolean(d.gerenteUserId && gerenteById.has(d.gerenteUserId));
        if (statusFilter === 'asignados' && !hasGerente) return false;
        if (statusFilter === 'sin_gerente' && hasGerente) return false;
        if (!q) return true;
        const g = d.gerenteUserId ? gerenteById.get(d.gerenteUserId) : undefined;
        return (
          d.nombre.toLowerCase().includes(q) ||
          (d.descripcion || '').toLowerCase().includes(q) ||
          (g?.name || d.gerenteNombre || '').toLowerCase().includes(q) ||
          (g?.gerenciaNombre || d.gerenciaNombre || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }, [departments, searchQuery, statusFilter, gerenteById]);

  const assignedCount = useMemo(
    () => departments.filter(d => d.gerenteUserId && gerenteById.has(d.gerenteUserId)).length,
    [departments, gerenteById]
  );

  const openNewModal = () => {
    setEditingId(null);
    setDeptName('');
    setDeptGerenteId(gerentes[0]?.id || '');
    setDeptDesc('');
    setIsModalOpen(true);
  };

  const openEditModal = (d: DepartmentRecord) => {
    setEditingId(d.id);
    setDeptName(d.nombre);
    setDeptGerenteId(d.gerenteUserId || '');
    setDeptDesc(d.descripcion || '');
    setIsModalOpen(true);
  };

  const handleSaveModal = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = deptName.trim();
    if (!cleanName) {
      onShowToast?.('Ingresa el nombre del departamento.', 'error');
      return;
    }

    const norm = normalizeDeptKey(cleanName);
    const duplicate = departments.find(
      d => d.id !== editingId && normalizeDeptKey(d.nombre) === norm
    );
    if (duplicate) {
      onShowToast?.(`El departamento "${duplicate.nombre}" ya existe en el catálogo.`, 'error');
      return;
    }

    const selectedGerente = deptGerenteId ? gerenteById.get(deptGerenteId) : undefined;
    const nowIso = new Date().toISOString();

    if (editingId) {
      const next = departments.map(d =>
        d.id === editingId
          ? {
              ...d,
              nombre: cleanName,
              gerenteUserId: selectedGerente?.id || undefined,
              gerenteNombre: selectedGerente?.name || undefined,
              gerenciaNombre:
                selectedGerente?.gerenciaNombre?.trim() || selectedGerente?.name || undefined,
              descripcion: deptDesc.trim() || undefined,
              actualizadoEn: nowIso,
            }
          : d
      );
      onSaveDepartments(next);
      onShowToast?.(`Departamento "${cleanName}" actualizado.`, 'success');
    } else {
      const created: DepartmentRecord = {
        id: `dept_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        nombre: cleanName,
        gerenteUserId: selectedGerente?.id || undefined,
        gerenteNombre: selectedGerente?.name || undefined,
        gerenciaNombre:
          selectedGerente?.gerenciaNombre?.trim() || selectedGerente?.name || undefined,
        descripcion: deptDesc.trim() || undefined,
        actualizadoEn: nowIso,
      };
      onSaveDepartments([...departments, created]);
      onShowToast?.(`Departamento "${cleanName}" agregado al catálogo.`, 'success');
    }

    setIsModalOpen(false);
  };

  const handleInlineAssignManager = (deptId: string, newGerenteId: string) => {
    const selectedGerente = newGerenteId ? gerenteById.get(newGerenteId) : undefined;
    const nowIso = new Date().toISOString();
    const next = departments.map(d =>
      d.id === deptId
        ? {
            ...d,
            gerenteUserId: selectedGerente?.id || undefined,
            gerenteNombre: selectedGerente?.name || undefined,
            gerenciaNombre:
              selectedGerente?.gerenciaNombre?.trim() || selectedGerente?.name || undefined,
            actualizadoEn: nowIso,
          }
        : d
    );
    onSaveDepartments(next);
    onShowToast?.('Asignación de Gerente actualizada.', 'success');
  };

  const handleDeleteDepartment = (dept: DepartmentRecord) => {
    if (!window.confirm(`¿Eliminar el departamento "${dept.nombre}" del catálogo?`)) return;
    onSaveDepartments(departments.filter(d => d.id !== dept.id));
    onShowToast?.(`Departamento "${dept.nombre}" eliminado.`, 'info');
  };

  const handleDetectFromEmployees = () => {
    const existingKeys = new Set(departments.map(d => normalizeDeptKey(d.nombre)));
    const nowIso = new Date().toISOString();
    const discovered: DepartmentRecord[] = [];
    const seenNew = new Set<string>();

    activeEmployees.forEach(emp => {
      const raw = emp.departamento?.trim();
      if (!raw) return;
      const key = normalizeDeptKey(raw);
      if (existingKeys.has(key) || seenNew.has(key)) return;
      seenNew.add(key);

      // Si el empleado ya traía gerencia y coincide con algún Gerente, vincular automáticamente
      const matchedGerente = emp.gerencia
        ? gerentes.find(
            g =>
              normalizeDeptKey(g.gerenciaNombre || g.name) === normalizeDeptKey(emp.gerencia)
          )
        : undefined;

      discovered.push({
        id: `dept_${Date.now()}_${discovered.length}_${Math.random().toString(36).slice(2, 5)}`,
        nombre: raw,
        gerenteUserId: matchedGerente?.id,
        gerenteNombre: matchedGerente?.name,
        gerenciaNombre:
          matchedGerente?.gerenciaNombre?.trim() ||
          matchedGerente?.name ||
          emp.gerencia?.trim() ||
          undefined,
        actualizadoEn: nowIso,
      });
    });

    if (discovered.length === 0) {
      onShowToast?.(
        'No se encontraron departamentos nuevos en el Padrón de Empleados.',
        'info'
      );
      return;
    }

    onSaveDepartments([...departments, ...discovered]);
    onShowToast?.(
      `Se detectaron y agregaron ${discovered.length} departamento(s) desde el Padrón.`,
      'success'
    );
  };

  return (
    <div className="space-y-6">
      {/* Banner superior */}
      <div className="ground-inverse rounded-3xl p-6 sm:p-8 bg-gradient-to-br from-[#0B0F17] via-[#111827] to-[#0D131F] border border-slate-800/80 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.35)] relative overflow-hidden text-white">
        <div className="absolute -right-20 -top-20 w-80 h-80 rounded-full bg-emerald-400/15 blur-[100px] pointer-events-none" />
        <div className="absolute -left-20 -bottom-20 w-80 h-80 rounded-full bg-sky-400/15 blur-[100px] pointer-events-none" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold text-[11px] uppercase tracking-wider inline-flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5" />
                Estructura Organizacional · CemenQtime
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-white/[0.06] border border-white/10 text-xs font-mono text-slate-300">
                {gerentes.length} Gerente(s) · {departments.length} Departamento(s)
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Catálogo de Departamentos y Gerencias
            </h1>
            <p className="text-xs sm:text-sm text-slate-300/85 leading-relaxed">
              Concentrado oficial de departamentos y a qué <strong>Gerente de Área</strong> responde cada uno. La lista de Gerentes se toma automáticamente de los usuarios marcados como Gerente en <strong>Usuarios y Accesos</strong> y alimenta la <strong>Calibración Salarial</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleDetectFromEmployees}
              className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white flex items-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4 text-sky-300" />
              Detectar del Padrón
            </button>
            <button
              type="button"
              onClick={openNewModal}
              className="px-4 py-2.5 rounded-xl bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-extrabold flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Nuevo Departamento
            </button>
          </div>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Gerentes Activos
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-2xl font-extrabold text-white tabular-nums">
              {gerentes.length}
            </span>
            <Crown className="w-5 h-5 text-amber-400" />
          </div>
        </div>
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Departamentos
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-2xl font-extrabold text-white tabular-nums">
              {departments.length}
            </span>
            <Building2 className="w-5 h-5 text-sky-400" />
          </div>
        </div>
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Con Gerente Asignado
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-2xl font-extrabold text-emerald-400 tabular-nums">
              {assignedCount}
            </span>
            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
          </div>
        </div>
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Sin Gerente
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span
              className={`text-2xl font-extrabold tabular-nums ${
                departments.length - assignedCount > 0 ? 'text-amber-400' : 'text-slate-300'
              }`}
            >
              {departments.length - assignedCount}
            </span>
            <AlertTriangle className="w-5 h-5 text-amber-400" />
          </div>
        </div>
      </div>

      {/* Sección 1: Gerentes Registrados (desde Usuarios) */}
      <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-white flex items-center gap-2">
              <Crown className="w-4 h-4 text-amber-400" />
              Gerentes de Área (Sincronizados desde Usuarios)
            </h2>
            <p className="text-xs text-[#87888C]">
              Cada tarjeta muestra la gerencia y los departamentos que responden a ese Gerente.
            </p>
          </div>
          {onNavigateToUsers && (
            <button
              type="button"
              onClick={onNavigateToUsers}
              className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-white/[0.06] border border-white/[0.08] text-xs font-bold text-[#A9DFD8] flex items-center gap-1.5 cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5" />
              Administrar Gerentes en Usuarios
            </button>
          )}
        </div>

        {managerCards.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/15 bg-[#171821]/60 p-6 text-center space-y-2">
            <Crown className="w-7 h-7 text-amber-400/70 mx-auto" />
            <p className="text-sm font-bold text-slate-200">
              Aún no hay usuarios marcados como Gerente
            </p>
            <p className="text-xs text-[#87888C] max-w-md mx-auto">
              Ve a <strong>Usuarios y Accesos</strong>, edita o crea un usuario y activa la opción{' '}
              <strong>"Es Gerente de Área"</strong> indicando el nombre de su Gerencia.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {managerCards.map(card => (
              <div
                key={card.gerente.id}
                className="rounded-xl border border-white/[0.08] bg-[#171821] p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30 mb-1">
                      <Crown className="w-3 h-3" />
                      {card.gerenciaLabel}
                    </span>
                    <h3 className="text-sm font-extrabold text-white truncate">
                      {card.gerente.name}
                    </h3>
                    <p className="text-[11px] text-[#87888C] truncate">{card.gerente.email}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="block text-lg font-extrabold text-[#A9DFD8] tabular-nums">
                      {card.totalEmployees}
                    </span>
                    <span className="text-[10px] text-[#87888C]">colaboradores</span>
                  </div>
                </div>

                <div className="pt-2 border-t border-white/[0.06]">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#87888C] block mb-1.5">
                    Departamentos a su cargo ({card.departments.length})
                  </span>
                  {card.departments.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {card.departments.map(d => (
                        <span
                          key={d.id}
                          className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-semibold text-emerald-300"
                        >
                          {d.nombre}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-xs text-slate-500 italic">
                      Sin departamentos asignados todavía
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sección 2: Tabla de Departamentos */}
      <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-[#87888C] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Buscar departamento, gerencia o gerente..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#171821] border border-white/[0.08] text-xs text-white placeholder:text-[#87888C] focus:outline-none focus:border-[#A9DFD8]"
            />
          </div>

          <div className="inline-flex items-center bg-[#171821] p-1 rounded-xl border border-white/[0.08] gap-1 self-start sm:self-auto">
            {(
              [
                ['todos', 'Todos'],
                ['asignados', 'Con Gerente'],
                ['sin_gerente', 'Sin Gerente'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  statusFilter === key
                    ? 'bg-[#21222D] text-[#A9DFD8]'
                    : 'text-[#87888C] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {sortedDepartments.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 p-8 text-center space-y-2">
            <Building2 className="w-8 h-8 text-slate-500 mx-auto" />
            <p className="text-sm font-bold text-slate-200">
              No hay departamentos registrados
            </p>
            <p className="text-xs text-[#87888C]">
              Crea departamentos manualmente con <strong>"Nuevo Departamento"</strong> o usa{' '}
              <strong>"Detectar del Padrón"</strong> para importar los existentes.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#171821] border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-[#87888C]">
                  <th className="py-3 px-4 font-bold">Departamento</th>
                  <th className="py-3 px-4 font-bold">Responde al Gerente</th>
                  <th className="py-3 px-4 font-bold">Gerencia</th>
                  <th className="py-3 px-3 font-bold text-center">Colaboradores</th>
                  <th className="py-3 px-4 font-bold text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-xs">
                {sortedDepartments.map(dept => {
                  const mgr = dept.gerenteUserId ? gerenteById.get(dept.gerenteUserId) : undefined;
                  const gerenciaText =
                    mgr?.gerenciaNombre?.trim() || dept.gerenciaNombre || 'Sin asignar';
                  const count = empCountByDept.get(normalizeDeptKey(dept.nombre)) || 0;

                  return (
                    <tr key={dept.id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-bold text-white">{dept.nombre}</div>
                        {dept.descripcion && (
                          <div className="text-[11px] text-[#87888C] mt-0.5">
                            {dept.descripcion}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 min-w-[230px]">
                        <select
                          value={dept.gerenteUserId || ''}
                          onChange={e => handleInlineAssignManager(dept.id, e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#171821] border border-white/[0.1] text-xs font-semibold text-white focus:outline-none focus:border-[#A9DFD8]"
                        >
                          <option value="">-- Sin gerente asignado --</option>
                          {gerentes.map(g => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                              {g.gerenciaNombre ? ` (${g.gerenciaNombre})` : ''}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                            mgr
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-700/40 text-slate-400 border-slate-600/40'
                          }`}
                        >
                          {gerenciaText}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span className="inline-flex items-center gap-1 font-bold text-slate-200 tabular-nums">
                          <Users className="w-3.5 h-3.5 text-[#A9DFD8]" />
                          {count}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(dept)}
                            className="p-1.5 rounded-lg bg-[#171821] hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer"
                            title="Editar departamento"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteDepartment(dept)}
                            className="p-1.5 rounded-lg bg-[#171821] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                            title="Eliminar departamento"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Crear / Editar Departamento */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-[#21222D] border border-white/15 p-6 shadow-2xl space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-extrabold text-white">
                {editingId ? 'Editar Departamento' : 'Nuevo Departamento'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 text-[#87888C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveModal} className="space-y-4">
              <div>
                <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                  Nombre del Departamento *
                </label>
                <input
                  type="text"
                  required
                  value={deptName}
                  onChange={e => setDeptName(e.target.value)}
                  placeholder="Ej. Seguridad e Higiene, Limpieza, Producción"
                  className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white focus:outline-none focus:border-[#A9DFD8]"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                  Responde al Gerente
                </label>
                <select
                  value={deptGerenteId}
                  onChange={e => setDeptGerenteId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white focus:outline-none focus:border-[#A9DFD8]"
                >
                  <option value="">-- Sin asignar todavía --</option>
                  {gerentes.map(g => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                      {g.gerenciaNombre ? ` — ${g.gerenciaNombre}` : ''}
                    </option>
                  ))}
                </select>
                {gerentes.length === 0 && (
                  <p className="text-[11px] text-amber-300 mt-1">
                    Primero marca al menos un usuario como Gerente en Usuarios y Accesos.
                  </p>
                )}
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                  Descripción / Notas (Opcional)
                </label>
                <input
                  type="text"
                  value={deptDesc}
                  onChange={e => setDeptDesc(e.target.value)}
                  placeholder="Ej. Planta norte, turno matutino y nocturno..."
                  className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white focus:outline-none focus:border-[#A9DFD8]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-[#171821] text-xs font-bold text-[#87888C] hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-extrabold cursor-pointer"
                >
                  Guardar Departamento
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
