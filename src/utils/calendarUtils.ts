/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { normalizarHorarioDia } from '../core/eventsHierarchy';

export const NOMBRES_DIAS_CORTO = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
export const NOMBRES_DIAS_COMPLETO = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const holidayYearCache = new Map<number, Record<string, string>>();

function getNthWeekdayOfMonthISO(year: number, month1Based: number, weekday: number, nth: number): string {
  const firstDay = new Date(year, month1Based - 1, 1, 12, 0, 0).getDay();
  const offset = (weekday - firstDay + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return `${year}-${String(month1Based).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Calcula los días de descanso obligatorio oficiales en México según el Art. 74 de la LFT
 * para cualquier año (incluyendo el 1 de octubre cada 6 años por transición del Poder Ejecutivo Federal).
 */
export function getOfficialMexicanHolidaysForYear(year: number): Record<string, string> {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return {};
  const cached = holidayYearCache.get(year);
  if (cached) return cached;

  const holidays: Record<string, string> = {
    [`${year}-01-01`]: 'Año Nuevo',
    [getNthWeekdayOfMonthISO(year, 2, 1, 1)]: 'Día de la Constitución',
    [getNthWeekdayOfMonthISO(year, 3, 1, 3)]: 'Natalicio de Benito Juárez',
    [`${year}-05-01`]: 'Día del Trabajo',
    [`${year}-09-16`]: 'Día de la Independencia',
    [getNthWeekdayOfMonthISO(year, 11, 1, 3)]: 'Revolución Mexicana',
    [`${year}-12-25`]: 'Navidad',
  };

  // Art. 74 fracción VII LFT (reforma 2024): 1 de octubre cada 6 años (2024, 2030, 2036...)
  if (year >= 2024 && (year - 2024) % 6 === 0) {
    holidays[`${year}-10-01`] = 'Transmisión del Poder Ejecutivo Federal';
  }

  holidayYearCache.set(year, holidays);
  return holidays;
}

/**
 * Devuelve el nombre del día festivo oficial LFT si la fecha ISO corresponde a uno; en caso contrario undefined.
 * Funciona dinámicamente para cualquier año (sin límite en 2028).
 */
export function getFestivoOficial(isoDate: string | undefined | null): string | undefined {
  if (!isoDate || typeof isoDate !== 'string') return undefined;
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(isoDate.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  return getOfficialMexicanHolidaysForYear(year)[isoDate.trim()];
}

const seedHolidays: Record<string, string> = {};
for (let y = 2024; y <= 2030; y++) {
  Object.assign(seedHolidays, getOfficialMexicanHolidaysForYear(y));
}

// Días festivos oficiales en México (dinámico para cualquier año vía Proxy, compatible con FESTIVOS_OFICIALES[isoDate])
export const FESTIVOS_OFICIALES: Record<string, string> = new Proxy(seedHolidays, {
  get(target, prop) {
    if (typeof prop === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prop)) {
      return getFestivoOficial(prop);
    }
    return Reflect.get(target, prop);
  },
  has(target, prop) {
    if (typeof prop === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prop)) {
      return Boolean(getFestivoOficial(prop));
    }
    return Reflect.has(target, prop);
  },
});

export const OPCIONES_INCIDENCIA = [
  "",
  "Asistencia",
  "Tiempo Extra",
  "Retardo",
  "Retardo Excesivo",
  "Falta",
  "Falta Injustificada",
  "Falta Confirmada",
  "Checada sin Gafete",
  "Checado sin Gafete",
  "Permiso sin goce",
  "Permiso con goce",
  "Pase Médico",
  "Vacaciones",
  "Incapacidad",
  "Descanso",
  "Festivo"
];

// Opciones disponibles para selección manual por parte del Supervisor
export const OPCIONES_INCIDENCIA_SUPERVISOR = [
  "",
  "Asistencia",
  "Tiempo Extra",
  "Retardo",
  "Retardo Excesivo",
  "Falta",
  "Falta Injustificada",
  "Falta Confirmada",
  "Checada sin Gafete",
  "Checado sin Gafete",
  "Permiso sin goce",
  "Permiso con goce",
  "Pase Médico",
  "Vacaciones",
  "Incapacidad"
];

/**
 * Obtiene el día de la semana (0=Dom..6=Sáb) de forma determinista
 * sin sufrir desfases por huso horario (timezones).
 */
export function getDayOfWeekFromISO(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  // Usar Date constructor en hora local a las 12:00 para evitar cualquier borde de medianoche
  const date = new Date(y, m - 1, d, 12, 0, 0);
  return date.getDay();
}

/**
 * Suma o resta días a una fecha ISO "YYYY-MM-DD"
 */
export function addDaysToISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Retorna la lista de fechas ISO en el rango [inicioISO, finISO]
 */
export function getDateRangeISO(startISO: string, endISO: string): string[] {
  const result: string[] = [];
  let current = startISO;
  let safety = 0;
  while (current <= endISO && safety < 100) {
    result.push(current);
    current = addDaysToISO(current, 1);
    safety++;
  }
  return result;
}

export interface PayrollWeekOption {
  value: string; // "YYYY-MM-DD|YYYY-MM-DD"
  label: string;
  weekNumber: number;
  year: number;
  startISO: string;
  endISO: string;
}

/**
 * Genera las 52 semanas de nómina del año solicitado (por defecto 2026).
 * Alineado con el ciclo de nómina Jueves a Miércoles (o correspondiente a inicio de año).
 */
export function generatePayrollWeeks(year = 2026): PayrollWeekOption[] {
  const weeks: PayrollWeekOption[] = [];
  // En el sistema original: comienza en el primer jueves del año y cubre todos los jueves del año (52 o 53)
  let f = new Date(year, 0, 1, 12, 0, 0);
  f.setDate(f.getDate() + ((4 - f.getDay() + 7) % 7));

  let i = 1;
  while (f.getFullYear() === year && i <= 54) {
    const startY = f.getFullYear();
    const startM = String(f.getMonth() + 1).padStart(2, '0');
    const startD = String(f.getDate()).padStart(2, '0');
    const sF = `${startY}-${startM}-${startD}`;

    const fin = new Date(f.getTime());
    fin.setDate(fin.getDate() + 6);
    const endY = fin.getFullYear();
    const endM = String(fin.getMonth() + 1).padStart(2, '0');
    const endD = String(fin.getDate()).padStart(2, '0');
    const eF = `${endY}-${endM}-${endD}`;

    weeks.push({
      value: `${sF}|${eF}`,
      label: `Semana ${i} (${year}): del ${sF} al ${eF}`,
      weekNumber: i,
      year,
      startISO: sF,
      endISO: eF
    });

    f.setDate(f.getDate() + 7);
    i++;
  }

  return weeks;
}

/**
 * Normaliza cualquier ID de empleado asegurando formato estándar de 5 dígitos con ceros a la izquierda (ej: 615 -> 00615)
 */
export function normalizeEmployeeId(id: string | number | null | undefined): string {
  if (id === null || id === undefined) return '';
  const str = id.toString().trim();
  if (!str) return '';
  if (/^\d+$/.test(str)) {
    return parseInt(str, 10).toString().padStart(5, '0');
  }
  return str;
}

/**
 * Normaliza el nombre del supervisor actualizando relevos (ej: Omar Avalos -> Eudis Zenon)
 */
export function normalizeSupervisorName(name: string | null | undefined): string {
  if (!name) return '';
  const trimmed = name.toString().trim();
  if (!trimmed) return '';
  const upper = trimmed.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (upper.includes('OMAR') && upper.includes('AVALOS')) {
    return 'EUDIS ZENON';
  }
  return trimmed;
}


/**
 * Detecta automáticamente la semana de nómina (Jueves a Miércoles) que mejor coincide
 * con un conjunto de fechas ISO de checadas biométricas, incluyendo soporte multi-año dinámico.
 */
export function detectPayrollWeekFromDates(
  dates: string[],
  availableWeeks: PayrollWeekOption[]
): PayrollWeekOption | null {
  if (!dates || dates.length === 0) {
    return null;
  }

  // Contar frecuencias de checadas por fecha y detectar años presentes
  const dateCounts: Record<string, number> = {};
  const yearsPresent = new Set<number>();
  for (const d of dates) {
    if (d && typeof d === 'string') {
      dateCounts[d] = (dateCounts[d] || 0) + 1;
      const yr = parseInt(d.slice(0, 4), 10);
      if (!isNaN(yr) && yr >= 2020 && yr <= 2035) {
        yearsPresent.add(yr);
      }
    }
  }

  const candidateWeeksMap = new Map<string, PayrollWeekOption>();
  for (const w of availableWeeks || []) {
    candidateWeeksMap.set(w.value, w);
  }
  for (const yr of yearsPresent) {
    for (const w of generatePayrollWeeks(yr)) {
      if (!candidateWeeksMap.has(w.value)) {
        candidateWeeksMap.set(w.value, w);
      }
    }
  }

  let bestWeek: PayrollWeekOption | null = null;
  let maxOverlap = 0;

  for (const week of candidateWeeksMap.values()) {
    let currentScore = 0;
    for (const [isoDate, count] of Object.entries(dateCounts)) {
      if (isoDate >= week.startISO && isoDate <= week.endISO) {
        currentScore += count;
      }
    }

    if (currentScore > maxOverlap) {
      maxOverlap = currentScore;
      bestWeek = week;
    }
  }

  return bestWeek;
}

/**
 * Formatea en texto claro de qué hora a qué hora es un horario programado
 * (ej. "Lun-Vie: 08:00 a 16:00 hrs · Sáb: 08:00 a 13:30 hrs")
 */
export function formatScheduleHoursSummary(
  cfg?: {
    nombre?: string;
    dias?: Record<number, { entrada: string; salida: string; comida?: number; cruzaMedianoche?: boolean } | null>;
    turnos?: Record<number, { entrada: string; salida: string; comida?: number; cruzaMedianoche?: boolean } | null>;
  } | null
): string {
  const map = cfg?.dias || cfg?.turnos;
  if (!cfg || !map) return 'Lun-Vie: 08:00 a 16:00 hrs · Sáb: 08:00 a 13:30 hrs';

  const groups: Array<{ days: string[]; range: string }> = [];
  const dayOrder = [1, 2, 3, 4, 5, 6, 0]; // Lun a Dom
  const dayNames: Record<number, string> = {
    1: 'Lun',
    2: 'Mar',
    3: 'Mié',
    4: 'Jue',
    5: 'Vie',
    6: 'Sáb',
    0: 'Dom',
  };

  for (const d of dayOrder) {
    const rawShift = map[d];
    if (!rawShift || !rawShift.entrada || !rawShift.salida) continue;
    const shift = normalizarHorarioDia({
      entrada: rawShift.entrada,
      salida: rawShift.salida,
      comida: rawShift.comida ?? 60,
      cruzaMedianoche: Boolean(rawShift.cruzaMedianoche),
    });
    if (!shift) continue;
    const rangeStr = `${shift.entrada} a ${shift.salida} hrs${shift.cruzaMedianoche ? ' (+1d)' : ''}`;
    const last = groups[groups.length - 1];
    if (last && last.range === rangeStr) {
      last.days.push(dayNames[d]);
    } else {
      groups.push({ days: [dayNames[d]], range: rangeStr });
    }
  }

  if (groups.length === 0) return 'Sin turnos activos';

  return groups
    .map(g => {
      const dayLabel =
        g.days.length > 2
          ? `${g.days[0]}-${g.days[g.days.length - 1]}`
          : g.days.join(', ');
      return `${dayLabel}: ${g.range}`;
    })
    .join(' · ');
}



