/**
 * Pop-up de detección de empleados nuevos al subir la base de datos.
 * Nunca sobrescribe empleados existentes: muestra únicamente los IDs nuevos detectados
 * y permite asignarles Supervisor (Lista) y Horario directamente antes de darlos de alta.
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Clock, UserPlus, Users, X } from 'lucide-react';
import type { Employee, ScheduleConfig } from '../../types/attendance';

export interface NewEmployeeAssignmentDraft {
  employee: Employee;
  supervisor: string;
  horario: string;
}

interface NewEmployeesDetectedModalProps {
  isOpen: boolean;
  newEmployees: Employee[];
  existingSupervisors: string[];
  schedules: Record<string, ScheduleConfig>;
  sourceFileName: string;
  skippedExistingCount: number;
  onConfirm: (assignments: NewEmployeeAssignmentDraft[]) => void;
  onClose: () => void;
}

export const NewEmployeesDetectedModal: React.FC<NewEmployeesDetectedModalProps> = ({
  isOpen,
  newEmployees,
  existingSupervisors,
  schedules,
  sourceFileName,
  skippedExistingCount,
  onConfirm,
  onClose,
}) => {
  const scheduleCodes = Object.keys(schedules);
  const [drafts, setDrafts] = useState<NewEmployeeAssignmentDraft[]>([]);

  useEffect(() => {
    if (isOpen && newEmployees.length > 0) {
      setDrafts(
        newEmployees.map((emp) => ({
          employee: emp,
          supervisor:
            emp.jefe && emp.jefe !== 'GENERAL' && emp.jefe !== 'General'
              ? emp.jefe
              : existingSupervisors[0] || '',
          horario: emp.horario || scheduleCodes[0] || 'ADMO',
        }))
      );
    }
  }, [isOpen, newEmployees]);

  if (!isOpen || newEmployees.length === 0) return null;

  const updateDraft = (idx: number, patch: Partial<Pick<NewEmployeeAssignmentDraft, 'supervisor' | 'horario'>>) => {
    setDrafts((prev) => prev.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
  };

  const missingCount = drafts.filter((d) => !d.supervisor.trim() || !d.horario.trim()).length;

  return createPortal(
    <div className="ground-inverse fixed inset-0 z-[185] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl bg-[#181B26] border border-white/[0.1] shadow-2xl overflow-hidden text-slate-100">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] bg-[#131520] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-500/15 border border-teal-400/30 flex items-center justify-center text-teal-300 shrink-0">
              <UserPlus className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-white">
                {newEmployees.length === 1
                  ? 'Se detectó 1 empleado nuevo'
                  : `Se detectaron ${newEmployees.length} empleados nuevos`}
              </h2>
              <p className="text-xs text-slate-400">
                Archivo: <strong className="text-slate-200">{sourceFileName}</strong> ·{' '}
                {skippedExistingCount} empleado(s) existente(s) protegidos sin sobrescribir.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
            title="Cancelar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Notice */}
        <div className="px-6 pt-4">
          <div className="px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-400/30 text-amber-200 text-xs leading-relaxed">
            Asigna el <strong>Supervisor (Lista)</strong> y el <strong>Horario</strong> a cada empleado nuevo detectado
            para darlo de alta dentro del sistema. Ningún colaborador ya registrado fue modificado.
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto p-6">
          <div className="rounded-xl border border-white/[0.08] overflow-hidden bg-[#12141E]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/[0.08] text-[10px] uppercase tracking-wider text-slate-400 bg-white/[0.02]">
                  <th className="py-2.5 px-3.5">No. Emp</th>
                  <th className="py-2.5 px-3">Colaborador</th>
                  <th className="py-2.5 px-3">
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3 h-3 text-teal-400" /> Supervisor / Lista
                    </span>
                  </th>
                  <th className="py-2.5 px-3">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-teal-400" /> Horario
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-xs">
                {drafts.map((d, idx) => (
                  <tr key={d.employee.id} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 px-3.5 font-mono font-bold text-teal-300">
                      #{d.employee.id}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-white">{d.employee.nombre}</div>
                      {d.employee.puesto && (
                        <div className="text-[11px] text-slate-400">{d.employee.puesto}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <select
                        value={d.supervisor}
                        onChange={(e) => updateDraft(idx, { supervisor: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#1D2030] border border-white/[0.12] text-xs text-white focus:outline-none focus:border-teal-400"
                      >
                        <option value="">-- Seleccionar supervisor --</option>
                        {existingSupervisors.map((sup) => (
                          <option key={sup} value={sup}>
                            {sup}
                          </option>
                        ))}
                        {d.supervisor && !existingSupervisors.includes(d.supervisor) && (
                          <option value={d.supervisor}>{d.supervisor}</option>
                        )}
                      </select>
                    </td>
                    <td className="py-2.5 px-3">
                      <select
                        value={d.horario}
                        onChange={(e) => updateDraft(idx, { horario: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#1D2030] border border-white/[0.12] text-xs text-white focus:outline-none focus:border-teal-400"
                      >
                        <option value="">-- Seleccionar horario --</option>
                        {scheduleCodes.map((code) => (
                          <option key={code} value={code}>
                            {code} {schedules[code]?.nombre ? `— ${schedules[code].nombre}` : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] bg-[#131520] flex items-center justify-between gap-3">
          <span className="text-xs text-slate-400">
            {missingCount > 0
              ? `Faltan ${missingCount} registro(s) por asignar supervisor u horario.`
              : 'Todos los empleados nuevos tienen supervisor y horario asignados.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-xs font-semibold cursor-pointer"
            >
              Omitir
            </button>
            <button
              type="button"
              disabled={missingCount > 0}
              onClick={() => onConfirm(drafts)}
              className="px-4 py-2 rounded-xl bg-teal-400 hover:bg-teal-300 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Dar de alta ({drafts.length})</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
