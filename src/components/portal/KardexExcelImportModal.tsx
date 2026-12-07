import React, { useMemo, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, Upload, X } from 'lucide-react';
import type { Employee } from '../../types/attendance';
import { normalizeEmployeeId, normalizeSupervisorName } from '../../utils/calendarUtils';
import { parseCsvMatrix } from '../../utils/csvParser';

export type KardexFieldKey =
  | 'id'
  | 'nombre'
  | 'nombrePila'
  | 'apellidoPaterno'
  | 'apellidoMaterno'
  | 'curp'
  | 'rfc'
  | 'nss'
  | 'puesto'
  | 'departamento'
  | 'gerencia'
  | 'jefe'
  | 'empresa'
  | 'sueldoDiario'
  | 'fechaIngreso'
  | 'status'
  | 'fechaBaja'
  | 'motivoBaja'
  | 'telefono'
  | 'correo';

const KARDEX_FIELDS: Array<{ key: KardexFieldKey; label: string; required?: boolean; patterns: RegExp[] }> = [
  { key: 'id', label: 'No. Empleado / Código', required: true, patterns: [/^(codigo|no\.?\s*emp|num\.?\s*emp|id|clave|empleado|numero)$/i, /codigo.*emp|num.*emp/i] },
  { key: 'nombre', label: 'Nombre Completo (si viene junto)', patterns: [/^nombre\s*completo$/i, /^colaborador$/i, /^empleado$/i, /^nombre$/i] },
  { key: 'nombrePila', label: 'Nombre(s) (si viene separado)', patterns: [/^nombre\(s\)$/i, /^nombres$/i, /^primer\s*nombre$/i] },
  { key: 'apellidoPaterno', label: 'Apellido Paterno', patterns: [/ap.*pat/i, /^paterno$/i, /^apellido\s*1$/i] },
  { key: 'apellidoMaterno', label: 'Apellido Materno', patterns: [/ap.*mat/i, /^materno$/i, /^apellido\s*2$/i] },
  { key: 'curp', label: 'CURP', patterns: [/^curp$/i, /curp/i] },
  { key: 'rfc', label: 'RFC', patterns: [/^rfc$/i, /rfc/i] },
  { key: 'nss', label: 'NSS / IMSS', patterns: [/^nss$/i, /imss|seguro\s*social|afiliacion/i] },
  { key: 'puesto', label: 'Puesto / Cargo', patterns: [/puesto|cargo|posicion/i] },
  { key: 'departamento', label: 'Departamento', patterns: [/depto|departamento|area/i] },
  { key: 'gerencia', label: 'Gerencia', patterns: [/gerencia|direccion/i] },
  { key: 'jefe', label: 'Supervisor / Lista', patterns: [/supervisor|jefe|lider|lista/i] },
  { key: 'empresa', label: 'Empresa / Razón Social', patterns: [/empresa|razon\s*social|compania/i] },
  { key: 'sueldoDiario', label: 'Sueldo Diario ($)', patterns: [/sueldo\s*diario|salario\s*diario|s\.?d\.?$/i, /sueldo|salario/i] },
  { key: 'fechaIngreso', label: 'Fecha de Ingreso / Alta', patterns: [/fecha.*ingres|fecha.*alta|f\.?\s*alta|f\.?\s*ingreso|antiguedad/i] },
  { key: 'status', label: 'Estatus (Activo / Baja)', patterns: [/estatus|status|estado|situacion/i] },
  { key: 'fechaBaja', label: 'Fecha de Baja', patterns: [/fecha.*baja|f\.?\s*baja/i] },
  { key: 'motivoBaja', label: 'Motivo de Baja', patterns: [/motivo.*baja|causa.*baja/i] },
  { key: 'telefono', label: 'Teléfono / WhatsApp', patterns: [/tel|cel|whatsapp|movil/i] },
  { key: 'correo', label: 'Correo Electrónico', patterns: [/correo|email|e-mail|mail/i] },
];

function stripAccents(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function normalizeKardexDate(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 10000 && raw < 80000) {
    // Serial de fecha Excel (base 1899-12-30)
    const utcMs = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    }
  }
  const s = String(raw).trim();
  const iso = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (dmy) {
    const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${yr}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return s;
}

export function parseKardexNumber(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const cleaned = String(raw).replace(/[$,\sMXN]/gi, '').trim();
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function autoDetectMapping(headers: string[]): Partial<Record<KardexFieldKey, number>> {
  const mapping: Partial<Record<KardexFieldKey, number>> = {};
  const usedCols = new Set<number>();

  for (const field of KARDEX_FIELDS) {
    for (const pat of field.patterns) {
      const idx = headers.findIndex((h, i) => !usedCols.has(i) && pat.test(stripAccents(h)));
      if (idx !== -1) {
        mapping[field.key] = idx;
        usedCols.add(idx);
        break;
      }
    }
  }
  return mapping;
}

interface KardexExcelImportModalProps {
  existingEmployees: Record<string, Employee>;
  onClose: () => void;
  onImport: (employees: Employee[], fileName: string) => void;
}

export const KardexExcelImportModal: React.FC<KardexExcelImportModalProps> = ({
  existingEmployees,
  onClose,
  onImport,
}) => {
  const [fileName, setFileName] = useState('');
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [sheetsData, setSheetsData] = useState<Record<string, unknown[][]>>({});
  const [headerRowIdx, setHeaderRowIdx] = useState(0);
  const [mapping, setMapping] = useState<Partial<Record<KardexFieldKey, number>>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const matrix = useMemo(() => sheetsData[selectedSheet] || [], [sheetsData, selectedSheet]);
  const headers = useMemo(
    () => (matrix[headerRowIdx] || []).map((cell, idx) => String(cell ?? '').trim() || `Columna ${idx + 1}`),
    [matrix, headerRowIdx]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoading(true);
    setError(null);
    try {
      const lower = file.name.toLowerCase();
      let loadedSheets: Record<string, unknown[][]> = {};
      if (lower.endsWith('.csv')) {
        const text = new TextDecoder('ISO-8859-1').decode(await file.arrayBuffer());
        loadedSheets = { CSV: parseCsvMatrix(text) };
      } else {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
        for (const name of wb.SheetNames) {
          loadedSheets[name] = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '' });
        }
      }
      const names = Object.keys(loadedSheets);
      if (names.length === 0) throw new Error('El archivo no contiene hojas legibles.');
      const first = names[0];
      const firstMatrix = loadedSheets[first] || [];

      // Auto-detectar fila de encabezados (primera fila con >= 3 celdas no vacías)
      let detectedHeaderRow = 0;
      for (let i = 0; i < Math.min(15, firstMatrix.length); i++) {
        const nonEmpty = (firstMatrix[i] || []).filter(c => String(c ?? '').trim() !== '').length;
        if (nonEmpty >= 3) {
          detectedHeaderRow = i;
          break;
        }
      }

      const detectedHeaders = (firstMatrix[detectedHeaderRow] || []).map((c, idx) => String(c ?? '').trim() || `Columna ${idx + 1}`);
      setFileName(file.name);
      setSheetNames(names);
      setSelectedSheet(first);
      setSheetsData(loadedSheets);
      setHeaderRowIdx(detectedHeaderRow);
      setMapping(autoDetectMapping(detectedHeaders));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer el archivo Excel.');
    } finally {
      setLoading(false);
    }
  };

  const parsedEmployees = useMemo<Employee[]>(() => {
    if (mapping.id === undefined || matrix.length <= headerRowIdx + 1) return [];
    const nowIso = new Date().toISOString();
    const out: Employee[] = [];
    const seen = new Set<string>();

    const getCell = (row: unknown[], key: KardexFieldKey): string => {
      const col = mapping[key];
      if (col === undefined) return '';
      return String(row[col] ?? '').trim();
    };

    for (let r = headerRowIdx + 1; r < matrix.length; r++) {
      const row = matrix[r] || [];
      const rawId = getCell(row, 'id');
      const id = normalizeEmployeeId(rawId);
      if (!id || seen.has(id)) continue;

      const existing = existingEmployees[id];
      const nombreFull = getCell(row, 'nombre');
      const nombrePartes = [
        getCell(row, 'nombrePila'),
        getCell(row, 'apellidoPaterno'),
        getCell(row, 'apellidoMaterno'),
      ].filter(Boolean).join(' ');
      const nombre = (nombreFull || nombrePartes || existing?.nombre || '').trim();
      if (!nombre) continue;

      seen.add(id);

      const rawStatus = stripAccents(getCell(row, 'status')).toLowerCase();
      const rawFechaBaja = normalizeKardexDate(mapping.fechaBaja !== undefined ? row[mapping.fechaBaja] : '');
      const isBaja =
        rawStatus.includes('baja') ||
        rawStatus.includes('inactiv') ||
        rawStatus === 'b' ||
        rawStatus === '0' ||
        Boolean(rawFechaBaja);
      const status: 'activo' | 'inactivo' =
        rawStatus || rawFechaBaja ? (isBaja ? 'inactivo' : 'activo') : existing?.status || 'activo';

      const sueldoDiario =
        mapping.sueldoDiario !== undefined ? parseKardexNumber(row[mapping.sueldoDiario]) : undefined;
      const fechaIngreso =
        mapping.fechaIngreso !== undefined ? normalizeKardexDate(row[mapping.fechaIngreso]) : '';

      const rawJefe = getCell(row, 'jefe');
      const jefe = existing?.listaPersonalizada
        ? existing.jefe
        : rawJefe
        ? normalizeSupervisorName(rawJefe)
        : existing?.jefe || 'GENERAL';

      out.push({
        ...(existing || {}),
        id,
        nombre,
        jefe,
        horario: existing?.horario || '',
        curp: getCell(row, 'curp').toUpperCase() || existing?.curp,
        rfc: getCell(row, 'rfc').toUpperCase() || existing?.rfc,
        nss: getCell(row, 'nss') || existing?.nss,
        puesto: getCell(row, 'puesto') || existing?.puesto,
        departamento: getCell(row, 'departamento') || existing?.departamento,
        gerencia: getCell(row, 'gerencia') || existing?.gerencia,
        empresa: getCell(row, 'empresa').toUpperCase() || existing?.empresa,
        sueldoDiario: sueldoDiario !== undefined ? sueldoDiario : existing?.sueldoDiario,
        fechaIngreso: fechaIngreso || existing?.fechaIngreso,
        telefono: getCell(row, 'telefono') || existing?.telefono,
        correo: getCell(row, 'correo') || existing?.correo,
        status,
        fechaBaja: status === 'inactivo' ? rawFechaBaja || existing?.fechaBaja : undefined,
        motivoBaja: status === 'inactivo' ? getCell(row, 'motivoBaja') || existing?.motivoBaja : undefined,
        origenArchivo: fileName || existing?.origenArchivo,
        actualizadoEn: nowIso,
      });
    }
    return out;
  }, [matrix, headerRowIdx, mapping, existingEmployees, fileName]);

  const stats = useMemo(() => {
    let nuevos = 0;
    let actualizados = 0;
    let bajas = 0;
    for (const e of parsedEmployees) {
      if (existingEmployees[e.id]) actualizados++;
      else nuevos++;
      if (e.status === 'inactivo') bajas++;
    }
    return { nuevos, actualizados, bajas };
  }, [parsedEmployees, existingEmployees]);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-[#21222D] border border-white/10 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-[#A9DFD8]" />
            <div>
              <h3 className="text-sm font-extrabold text-white">Importar Kardex de Empleados (Mapeo de Columnas)</h3>
              <p className="text-[11px] text-[#87888C]">
                Sube tu Excel (.xlsx / .xls / .csv) y asigna qué columna corresponde a cada dato del empleado.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-[#87888C] hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {/* Paso 1: Subir archivo */}
          <div className="bg-[#171821] border border-dashed border-white/20 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-white">
                {fileName ? `Archivo cargado: ${fileName}` : '1. Selecciona tu archivo Excel de Kardex'}
              </p>
              <p className="text-[11px] text-[#87888C]">
                Conserva automáticamente horarios asignados y listas blindadas existentes.
              </p>
            </div>
            <label className="px-3.5 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#93cfc7] text-[#171821] text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              {loading ? 'Leyendo...' : fileName ? 'Cambiar Archivo' : 'Subir Excel / CSV'}
              <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} className="hidden" />
            </label>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200">{error}</div>
          )}

          {matrix.length > 0 && (
            <>
              {/* Selector de hoja y fila de encabezados */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] font-bold text-[#87888C] uppercase mb-1">Hoja del Excel</label>
                  <select
                    value={selectedSheet}
                    onChange={e => {
                      const nextSheet = e.target.value;
                      setSelectedSheet(nextSheet);
                      const nextHeaders = ((sheetsData[nextSheet] || [])[0] || []).map((c, idx) => String(c ?? '').trim() || `Columna ${idx + 1}`);
                      setHeaderRowIdx(0);
                      setMapping(autoDetectMapping(nextHeaders));
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-white"
                  >
                    {sheetNames.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[#87888C] uppercase mb-1">Fila de Encabezados</label>
                  <select
                    value={headerRowIdx}
                    onChange={e => {
                      const idx = Number(e.target.value);
                      setHeaderRowIdx(idx);
                      const nextHeaders = (matrix[idx] || []).map((c, i) => String(c ?? '').trim() || `Columna ${i + 1}`);
                      setMapping(autoDetectMapping(nextHeaders));
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-white"
                  >
                    {matrix.slice(0, 12).map((row, idx) => (
                      <option key={idx} value={idx}>
                        Fila {idx + 1}: {(row || []).filter(Boolean).slice(0, 4).join(' | ').slice(0, 60)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Paso 2: Mapeo de Columnas */}
              <div>
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#A9DFD8] mb-2">
                  2. Mapeo de Columnas del Kardex
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                  {KARDEX_FIELDS.map(f => (
                    <div key={f.key} className="bg-[#171821] border border-white/[0.08] rounded-xl p-2.5">
                      <label className="block text-[11px] font-bold text-slate-200 mb-1">
                        {f.label} {f.required && <span className="text-rose-400">*</span>}
                      </label>
                      <select
                        value={mapping[f.key] ?? ''}
                        onChange={e =>
                          setMapping(prev => ({
                            ...prev,
                            [f.key]: e.target.value === '' ? undefined : Number(e.target.value),
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#21222D] border border-white/10 text-xs text-white"
                      >
                        <option value="">— No importar —</option>
                        {headers.map((h, i) => (
                          <option key={i} value={i}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Paso 3: Vista previa */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                    3. Vista Previa ({parsedEmployees.length} colaboradores listos)
                  </h4>
                  <div className="flex items-center gap-2 text-[11px] font-bold">
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">{stats.nuevos} nuevos</span>
                    <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300">{stats.actualizados} actualizaciones</span>
                    {stats.bajas > 0 && (
                      <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300">{stats.bajas} bajas</span>
                    )}
                  </div>
                </div>
                <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#171821]">
                  <table className="w-full text-left text-[11px] border-collapse">
                    <thead className="bg-white/[0.04] text-[#87888C] uppercase">
                      <tr>
                        <th className="p-2">ID</th>
                        <th className="p-2">Nombre</th>
                        <th className="p-2">CURP</th>
                        <th className="p-2">Ingreso</th>
                        <th className="p-2">Sueldo Diario</th>
                        <th className="p-2">Depto / Gerencia</th>
                        <th className="p-2">Estatus</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 text-slate-200">
                      {parsedEmployees.slice(0, 6).map(emp => (
                        <tr key={emp.id}>
                          <td className="p-2 font-mono text-[#A9DFD8]">{emp.id}</td>
                          <td className="p-2 font-semibold">{emp.nombre}</td>
                          <td className="p-2 font-mono">{emp.curp || '—'}</td>
                          <td className="p-2 font-mono">{emp.fechaIngreso || '—'}</td>
                          <td className="p-2 font-mono">{emp.sueldoDiario ? `$${emp.sueldoDiario.toFixed(2)}` : '—'}</td>
                          <td className="p-2">{[emp.departamento, emp.gerencia].filter(Boolean).join(' / ') || '—'}</td>
                          <td className="p-2">
                            {emp.status === 'inactivo' ? (
                              <span className="text-rose-300 font-bold">BAJA {emp.fechaBaja || ''}</span>
                            ) : (
                              <span className="text-emerald-300 font-bold">ACTIVO</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-white/10 bg-[#171821]/70 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-slate-300 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={parsedEmployees.length === 0}
            onClick={() => onImport(parsedEmployees, fileName)}
            className="px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#93cfc7] text-[#171821] text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <CheckCircle2 className="w-4 h-4" />
            Importar {parsedEmployees.length} Colaboradores al Padrón
          </button>
        </div>
      </div>
    </div>
  );
};
