/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DayEventStore,
  DaySchedule,
  DEFAULT_OVERTIME_RULES,
  Employee,
  EmployeeReport,
  EventsDB,
  isEmployeeActive,
  OvertimeRulesConfig,
  PayrollSummary,
  ProcessedDay,
  RawPunchItem,
  ReadingMode,
  ScheduleConfig,
  TipoJornadaLFT
} from '../types/attendance';
import {
  addDaysToISO,
  getDateRangeISO,
  getDayOfWeekFromISO,
  getFestivoOficial,
  NOMBRES_DIAS_CORTO,
  normalizeEmployeeId
} from '../utils/calendarUtils';
import {
  circularTimeDiffMinutes,
  clasificarChecadaUnica,
  elegirHoraMasCercana,
  ENTRADAS_PRIORIDAD,
  evaluarHoraEntrada,
  filtrarRebotesChecadas,
  normalizarHorarioDia,
  SALIDAS_PRIORIDAD,
  sortHoursNumerically,
  timeToMinutes
} from './eventsHierarchy';

/**
 * Busca el código de horario válido dentro del catálogo (soportando diferencias de mayúsculas/espacios).
 */
export function resolveScheduleCodeInCatalog(
  horariosDB: Record<string, ScheduleConfig>,
  rawCode: string | undefined | null
): string {
  if (!rawCode || !horariosDB) return '';
  const clean = rawCode.trim();
  if (!clean) return '';
  if (horariosDB[clean]) return clean;
  const upper = clean.toUpperCase();
  if (horariosDB[upper]) return upper;
  const matchKey = Object.keys(horariosDB).find(k => k.trim().toUpperCase() === upper);
  return matchKey || '';
}

/**
 * Obtiene la configuración de horario normalizada para un día específico de la semana (0..6).
 * Si el empleado aún no tiene un código de horario personalizado en el catálogo,
 * enlaza con el horario base programado ('ADMO' o el primero activo) para detectar días laborales y checadas faltantes.
 */
export function getScheduleForDay(
  horariosDB: Record<string, ScheduleConfig>,
  scheduleCode: string | undefined,
  dayOfWeek: number
): DaySchedule | null {
  const matchedCode = resolveScheduleCodeInCatalog(horariosDB, scheduleCode);
  const effectiveCode = matchedCode || (horariosDB['ADMO'] ? 'ADMO' : Object.keys(horariosDB)[0]);
  if (!effectiveCode || !horariosDB[effectiveCode]) return null;
  const config = horariosDB[effectiveCode] as ScheduleConfig & {
    turnos?: Record<number, DaySchedule | null>;
  };
  const dayMap = config.dias || config.turnos;
  if (!dayMap) return null;
  const rawDay = dayMap[dayOfWeek] ?? (dayMap as Record<string, DaySchedule | null>)[String(dayOfWeek)] ?? null;
  return normalizarHorarioDia(rawDay);
}

/**
 * Obtiene un día de horario de referencia del empleado (el primer día activo de su semana programada).
 * Sirve para saber si un empleado es de turno nocturno o diurno incluso en sus días de descanso (ej. Sábado o Domingo).
 */
export function getReferenceScheduleForEmployee(
  horariosDB: Record<string, ScheduleConfig>,
  scheduleCode: string | undefined
): DaySchedule | null {
  const matchedCode = resolveScheduleCodeInCatalog(horariosDB, scheduleCode);
  const effectiveCode = matchedCode || (horariosDB['ADMO'] ? 'ADMO' : Object.keys(horariosDB)[0]);
  if (!effectiveCode || !horariosDB[effectiveCode]) return null;
  const config = horariosDB[effectiveCode] as ScheduleConfig & {
    turnos?: Record<number, DaySchedule | null>;
  };
  const dayMap = config.dias || config.turnos;
  if (!dayMap) return null;
  for (let i = 1; i <= 6; i++) {
    const rawDay = dayMap[i] ?? (dayMap as Record<string, DaySchedule | null>)[String(i)];
    if (rawDay) return normalizarHorarioDia(rawDay);
  }
  const sunDay = dayMap[0] ?? (dayMap as Record<string, DaySchedule | null>)['0'];
  if (sunDay) return normalizarHorarioDia(sunDay);
  return null;
}

/**
 * Determina si una checada (en minutos) pertenece al bloque de Entrada nocturna o al bloque de Salida matutina
 * de un horario que cruza medianoche.
 */
function esChecadaDeEntradaNocturna(horaStr: string, horarioNocturno: DaySchedule): boolean {
  const minPunch = timeToMinutes(horaStr);
  const minEnt = timeToMinutes(horarioNocturno.entrada);
  const minSal = timeToMinutes(horarioNocturno.salida);
  const diffEnt = circularTimeDiffMinutes(minPunch, minEnt);
  const diffSal = circularTimeDiffMinutes(minPunch, minSal);
  if (diffEnt !== diffSal) {
    return diffEnt < diffSal;
  }
  return minPunch >= 14 * 60;
}

/**
 * Clasifica un horario según los Arts. 60 y 61 de la Ley Federal del Trabajo (México):
 * - Diurna (06:00–20:00): máximo 8.0 horas
 * - Mixta (abarca horario diurno y nocturno con < 3.5 horas en periodo nocturno): máximo 7.5 horas
 * - Nocturna (20:00–06:00, o turno con >= 3.5 horas en periodo nocturno): máximo 7.0 horas
 */
export function clasificarJornadaLFT(horarioProgramado: DaySchedule | null): {
  tipo: TipoJornadaLFT;
  maxHorasLegales: number;
  horasNocturnas: number;
} {
  const norm = normalizarHorarioDia(horarioProgramado);
  if (!norm) {
    return { tipo: 'diurna', maxHorasLegales: 8.0, horasNocturnas: 0 };
  }

  const start = timeToMinutes(norm.entrada);
  let end = timeToMinutes(norm.salida);
  if (end <= start || norm.cruzaMedianoche) {
    end += 1440;
  }

  // Ventanas nocturnas (20:00-24:00 y 00:00-06:00) sobre una línea de 48h para cubrir cruces de medianoche
  const nightWindows: Array<[number, number]> = [
    [0, 360],        // 00:00 - 06:00 día 1
    [1200, 1800],    // 20:00 día 1 - 06:00 día 2
    [2640, 2880],    // 20:00 - 24:00 día 2
  ];
  let nightMin = 0;
  for (const [wStart, wEnd] of nightWindows) {
    const overlap = Math.min(end, wEnd) - Math.max(start, wStart);
    if (overlap > 0) nightMin += overlap;
  }

  const horasNocturnas = Number((nightMin / 60).toFixed(2));
  if (horasNocturnas === 0) {
    return { tipo: 'diurna', maxHorasLegales: 8.0, horasNocturnas: 0 };
  }
  if (horasNocturnas >= 3.5) {
    return { tipo: 'nocturna', maxHorasLegales: 7.0, horasNocturnas };
  }
  return { tipo: 'mixta', maxHorasLegales: 7.5, horasNocturnas };
}

/**
 * Calcula la jornada esperada en horas a partir del horario programado,
 * soportando turnos normales, mixtos (7.5h LFT) y nocturnos (7h LFT) que cruzan medianoche.
 */
export function calcularJornadaEsperadaHrs(
  horarioProgramado: DaySchedule | null,
  tiempoComidaHrs: number,
  jornadaBase = 8.0,
  aplicarTopeLegalLFT = false
): number {
  const norm = normalizarHorarioDia(horarioProgramado);
  if (!norm) return jornadaBase;

  const entradaMin = timeToMinutes(norm.entrada);
  const salidaMin = timeToMinutes(norm.salida);
  let diffMin = salidaMin - entradaMin;
  if (diffMin <= 0 || norm.cruzaMedianoche) {
    diffMin += 1440; // Cruce de medianoche: suma 24 horas
  }

  const rawHoras = diffMin / 60;
  const horas = Math.max(0, rawHoras > 6 ? rawHoras - tiempoComidaHrs : rawHoras);
  if (aplicarTopeLegalLFT) {
    const { maxHorasLegales } = clasificarJornadaLFT(norm);
    return Math.min(horas, maxHorasLegales);
  }
  return horas;
}

/**
 * Garantiza que un DayEventStore tenga su lista `registrosCrudos` completa y ordenada,
 * incluso si proviene de un respaldo anterior.
 */
function ensureRegistrosCrudos(dia: DayEventStore): RawPunchItem[] {
  if (dia.registrosCrudos && dia.registrosCrudos.length > 0) {
    return dia.registrosCrudos
      .slice()
      .sort((a, b) => timeToMinutes(a.hora) - timeToMinutes(b.hora));
  }

  const reconstruidos: RawPunchItem[] = [];
  const agregar = (hora: string, codigo: string) => {
    if (!hora || hora === '--:--') return;
    if (!reconstruidos.some(r => r.hora === hora && r.codigo === codigo)) {
      reconstruidos.push({ hora, codigo });
    }
  };

  Object.keys(dia.entradas || {}).forEach(cod => {
    (dia.entradas[cod] || []).forEach(h => agregar(h, cod));
  });
  Object.keys(dia.salidas || {}).forEach(cod => {
    (dia.salidas[cod] || []).forEach(h => agregar(h, cod));
  });
  (dia.rstHoras || []).forEach(h => agregar(h, 'RST'));
  if (reconstruidos.length === 0 && dia.todas) {
    dia.todas.forEach(h => agregar(h, dia.isRST ? 'RST' : 'CHE'));
  }

  reconstruidos.sort((a, b) => timeToMinutes(a.hora) - timeToMinutes(b.hora));
  dia.registrosCrudos = reconstruidos;
  return reconstruidos;
}

export interface ConsolidateOptions {
  modoLectura?: ReadingMode;
  minutosRebote?: number;
}

/**
 * Consolida los eventos biométricos por empleado.
 * Corrige de raíz el problema donde un evento RST descartaba las entradas/salidas normales,
 * acomodaba una checada única de salida en la columna de entrada, o invertía Entrada y Salida.
 */
export function consolidarEventosConHorarios(
  eventosDB: EventsDB,
  empleadosDB: Record<string, Employee>,
  horariosDB: Record<string, ScheduleConfig>,
  options: ConsolidateOptions = {}
): EventsDB {
  const modoLectura: ReadingMode = options.modoLectura ?? 'checadas_reales';
  const minutosRebote = options.minutosRebote ?? 15;
  const resultado: EventsDB = JSON.parse(JSON.stringify(eventosDB));

  for (const empId in resultado) {
    const emp = empleadosDB[empId];
    const horarioRef = getReferenceScheduleForEmployee(horariosDB, emp?.horario);

    for (const fecha in resultado[empId]) {
      const dia = resultado[empId][fecha];
      const dayOfWeek = getDayOfWeekFromISO(fecha);
      const horarioProgramado = getScheduleForDay(horariosDB, emp?.horario, dayOfWeek);
      const refDia = horarioProgramado || horarioRef;

      const crudos = ensureRegistrosCrudos(dia);
      const efectivas = filtrarRebotesChecadas(crudos, minutosRebote);

      if (efectivas.length === 0) {
        dia.entradaFinal = null;
        dia.salidaFinal = null;
        dia.todas = [];
        continue;
      }

      // CASO 1: Solo hay 1 checada física efectiva en todo el día (checada huérfana)
      if (efectivas.length === 1) {
        const unica = efectivas[0];
        const posicion = clasificarChecadaUnica(unica, horarioProgramado, horarioRef);
        if (posicion === 'salida') {
          dia.entradaFinal = null;
          dia.salidaFinal = unica.hora;
        } else {
          dia.entradaFinal = unica.hora;
          dia.salidaFinal = null;
        }
        dia.todas = [unica.hora];
        continue;
      }

      // CASO 2: Hay 2 o más checadas efectivas en el día
      const todasLasHorasEfectivas = sortHoursNumerically(efectivas.map(e => e.hora));
      const esNocturno = Boolean(refDia && refDia.cruzaMedianoche);

      if (esNocturno && refDia) {
        // En un turno nocturno (ej. Entrada 22:00, Salida 06:00), las checadas de la noche son Entrada
        // y las checadas de la mañana son Salida (jamás poner 06:00 como Entrada y 22:00 como Salida).
        const candidatasEnt = todasLasHorasEfectivas.filter(h => esChecadaDeEntradaNocturna(h, refDia));
        const candidatasSal = todasLasHorasEfectivas.filter(h => !esChecadaDeEntradaNocturna(h, refDia));

        dia.entradaFinal = candidatasEnt.length > 0
          ? elegirHoraMasCercana(candidatasEnt, refDia.entrada, 'ultima')
          : null;
        dia.salidaFinal = candidatasSal.length > 0
          ? elegirHoraMasCercana(candidatasSal, refDia.salida, 'primera')
          : null;
      } else if (modoLectura === 'checadas_reales') {
        // MODO POR CHECADAS REALES (Turnos diurnos / vespertinos):
        if (horarioProgramado && !horarioProgramado.cruzaMedianoche && efectivas.length > 2) {
          // Si hay más de 2 checadas (ej. checó comida), elegir entrada cercana al inicio y salida cercana al fin
          const candidatasEnt = todasLasHorasEfectivas.slice(0, -1);
          const entElegida = elegirHoraMasCercana(candidatasEnt, horarioProgramado.entrada, 'primera');
          const minEnt = timeToMinutes(entElegida);
          const candidatasSal = todasLasHorasEfectivas.filter(h => timeToMinutes(h) > minEnt);
          const salElegida = candidatasSal.length > 0
            ? elegirHoraMasCercana(candidatasSal, horarioProgramado.salida, 'ultima')
            : todasLasHorasEfectivas[todasLasHorasEfectivas.length - 1];

          dia.entradaFinal = entElegida;
          dia.salidaFinal = salElegida;
        } else {
          // Con 2 checadas efectivas en turno diurno: primera del día = Entrada, última del día = Salida
          dia.entradaFinal = todasLasHorasEfectivas[0];
          dia.salidaFinal = todasLasHorasEfectivas[todasLasHorasEfectivas.length - 1];
        }
      } else {
        // MODO POR JERARQUÍA DE EVENTOS + RESCATE INTELIGENTE DE RST:
        let entradaSeleccionada: string | null = null;
        let mejorPrioridadEntrada = 999;

        for (const codigo in dia.entradas) {
          const prioridad = ENTRADAS_PRIORIDAD[codigo] ?? 99;
          if (prioridad < mejorPrioridadEntrada && dia.entradas[codigo]?.length > 0) {
            mejorPrioridadEntrada = prioridad;
            entradaSeleccionada = elegirHoraMasCercana(
              dia.entradas[codigo],
              horarioProgramado?.entrada,
              'primera'
            );
          }
        }

        let salidaSeleccionada: string | null = null;
        let mejorPrioridadSalida = 999;

        for (const codigo in dia.salidas) {
          const prioridad = SALIDAS_PRIORIDAD[codigo] ?? 99;
          if (prioridad < mejorPrioridadSalida && dia.salidas[codigo]?.length > 0) {
            mejorPrioridadSalida = prioridad;
            salidaSeleccionada = elegirHoraMasCercana(
              dia.salidas[codigo],
              horarioProgramado?.salida,
              'ultima'
            );
          }
        }

        // RESCATE CON RST / CHECADAS RESTANTES:
        if (!entradaSeleccionada && !salidaSeleccionada) {
          entradaSeleccionada = todasLasHorasEfectivas[0];
          salidaSeleccionada = todasLasHorasEfectivas[todasLasHorasEfectivas.length - 1];
        } else if (entradaSeleccionada && !salidaSeleccionada) {
          const minEnt = timeToMinutes(entradaSeleccionada);
          const posteriores = todasLasHorasEfectivas.filter(h => timeToMinutes(h) - minEnt > minutosRebote);
          if (posteriores.length > 0) {
            salidaSeleccionada = elegirHoraMasCercana(posteriores, horarioProgramado?.salida, 'ultima');
          } else {
            const anteriores = todasLasHorasEfectivas.filter(h => minEnt - timeToMinutes(h) > minutosRebote);
            if (anteriores.length > 0) {
              salidaSeleccionada = entradaSeleccionada;
              entradaSeleccionada = elegirHoraMasCercana(anteriores, horarioProgramado?.entrada, 'primera');
            }
          }
        } else if (!entradaSeleccionada && salidaSeleccionada) {
          const minSal = timeToMinutes(salidaSeleccionada);
          const anteriores = todasLasHorasEfectivas.filter(h => minSal - timeToMinutes(h) > minutosRebote);
          if (anteriores.length > 0) {
            entradaSeleccionada = elegirHoraMasCercana(anteriores, horarioProgramado?.entrada, 'primera');
          } else {
            const posteriores = todasLasHorasEfectivas.filter(h => timeToMinutes(h) - minSal > minutosRebote);
            if (posteriores.length > 0) {
              entradaSeleccionada = salidaSeleccionada;
              salidaSeleccionada = elegirHoraMasCercana(posteriores, horarioProgramado?.salida, 'ultima');
            }
          }
        }

        // Asegurar que en turnos diurnos la entrada sea siempre anterior a la salida
        if (
          entradaSeleccionada &&
          salidaSeleccionada &&
          !esNocturno &&
          timeToMinutes(entradaSeleccionada) > timeToMinutes(salidaSeleccionada)
        ) {
          const temp = entradaSeleccionada;
          entradaSeleccionada = salidaSeleccionada;
          salidaSeleccionada = temp;
        }

        dia.entradaFinal = entradaSeleccionada;
        dia.salidaFinal = salidaSeleccionada;
      }

      dia.todas = [];
      if (dia.entradaFinal) dia.todas.push(dia.entradaFinal);
      if (dia.salidaFinal && dia.salidaFinal !== dia.entradaFinal) {
        dia.todas.push(dia.salidaFinal);
      }
    }
  }

  return resultado;
}

/**
 * Aplica las reglas de redondeo y tope diario sobre los minutos de tiempo extra computables.
 */
function aplicarRedondeoYTopeExtra(
  minutosExtraRaw: number,
  rules: OvertimeRulesConfig
): number {
  if (minutosExtraRaw <= 0 || minutosExtraRaw < (rules.minutosMinimosParaExtra ?? 30)) {
    return 0;
  }

  let minutosComputables =
    rules.modoCalculoExtra === 'despues_del_umbral'
      ? Math.max(0, minutosExtraRaw - (rules.minutosMinimosParaExtra ?? 30))
      : minutosExtraRaw;

  switch (rules.redondeoExtra) {
    case '15_min':
      minutosComputables = Math.floor(minutosComputables / 15) * 15;
      break;
    case '30_min':
      minutosComputables = Math.floor(minutosComputables / 30) * 30;
      break;
    case '60_min':
      minutosComputables = Math.floor(minutosComputables / 60) * 60;
      break;
    case 'exacto':
    default:
      break;
  }

  let horasExtra = Number((minutosComputables / 60).toFixed(2));
  if (rules.topeMaximoExtraDiarioHrs && rules.topeMaximoExtraDiarioHrs > 0) {
    horasExtra = Math.min(horasExtra, rules.topeMaximoExtraDiarioHrs);
  }
  return Math.max(0, horasExtra);
}

export interface MetricasExtraOptions {
  toleranciaAntes?: number;
  toleranciaDespues?: number;
  comidaDefault?: number;
}

/**
 * Calcula las horas normales, horas extras, incidencia y advertencias de un día
 * a partir de una hora de entrada y salida dadas.
 * Se utiliza tanto en el cálculo automático como cuando el usuario edita manualmente una hora en la tabla.
 */
export function calcularMetricasDia(
  ent: string,
  sal: string,
  horarioProgramado: DaySchedule | null,
  jornadaBase = 8.0,
  isRST = false,
  vca?: string,
  isoDate?: string,
  tieneHorarioEmpleado?: boolean,
  overtimeRules?: OvertimeRulesConfig,
  extraOptions?: MetricasExtraOptions
): {
  hNormal: number;
  hExtra: number;
  incidencia: string;
  advertencia: string;
  huerfana: boolean;
  rowClass: ProcessedDay['rowClass'];
  tipoJornada?: TipoJornadaLFT;
} {
  const rules: OvertimeRulesConfig = {
    ...DEFAULT_OVERTIME_RULES,
    ...(overtimeRules || {}),
  };
  const normHorario = normalizarHorarioDia(horarioProgramado);
  let hNormal = 0;
  let hExtra = 0;
  let inc = '';
  let msg = '';
  let huerfana = false;
  let cls: ProcessedDay['rowClass'] = 'row-default';

  const tieneEnt = ent !== '--:--' && Boolean(ent);
  const tieneSal = sal !== '--:--' && Boolean(sal);

  if (tieneEnt && tieneSal) {
    const m1 = timeToMinutes(ent);
    const m2 = timeToMinutes(sal);
    let m1Efectiva = m1;

    // Si tiene horario programado y llegó antes de su hora de entrada (ej. 10 min antes),
    // aplicar la regla para NO contar llegada anticipada como tiempo extra.
    if (normHorario && rules.ignorarEntradaAnticipada) {
      const mEntProgramada = timeToMinutes(normHorario.entrada);
      let minAntesDeEntrada = mEntProgramada - m1;
      if (minAntesDeEntrada < -720) minAntesDeEntrada += 1440;
      if (minAntesDeEntrada > 720) minAntesDeEntrada -= 1440;

      if (minAntesDeEntrada > 0) {
        const superaUmbralAnticipado =
          rules.permitirExtraAntesEntradaConUmbral &&
          minAntesDeEntrada >= (rules.minutosMinimosAntesEntrada || 60);

        if (!superaUmbralAnticipado) {
          m1Efectiva = mEntProgramada;
        }
      }
    }

    let d = m2 - m1Efectiva;
    if (d < 0) d += 1440; // Cruce de medianoche
    // Solo evitar desborde de 24h si el colaborador entró temprano Y salió antes de su hora de entrada programada
    if (m1Efectiva !== m1 && m2 < m1Efectiva && m2 >= m1 && !normHorario?.cruzaMedianoche) {
      d = 0;
    }

    let totalDelDia = d / 60;
    const comidaDefaultHrs = (extraOptions?.comidaDefault ?? 60) / 60;
    const tiempoComida = normHorario ? (normHorario.comida / 60) : comidaDefaultHrs;

    if (totalDelDia > 6) {
      totalDelDia -= tiempoComida;
    }

    const esDiaDescanso = normHorario === null;
    const nombreFestivo = getFestivoOficial(isoDate);

    if (esDiaDescanso) {
      const rawExtraMin = Math.max(0, Math.round(totalDelDia * 60));
      hExtra = aplicarRedondeoYTopeExtra(rawExtraMin, rules);
      hNormal = 0;
      inc = hExtra > 0 ? 'Tiempo Extra' : 'Descanso';
      cls = 'row-success';
      msg =
        hExtra > 0
          ? `⏰ Día de descanso laborado: se está generando Tiempo Extra (+${hExtra.toFixed(2)} hrs)`
          : `⭐ Checada en día de descanso (${Math.round(totalDelDia * 60)} min, menor al mínimo de ${rules.minutosMinimosParaExtra} min para extra)`;
    } else {
      const jornadaEsperada = calcularJornadaEsperadaHrs(
        normHorario,
        tiempoComida,
        jornadaBase,
        Boolean(rules.aplicarTopeJornadaLFT)
      );
      hNormal = Math.max(0, Math.min(totalDelDia, jornadaEsperada));
      const rawExtraMin = Math.max(0, Math.round((totalDelDia - jornadaEsperada) * 60));
      hExtra = aplicarRedondeoYTopeExtra(rawExtraMin, rules);

      // Evaluar puntualidad vs tolerancias configuradas
      const evalEnt = evaluarHoraEntrada(
        ent,
        normHorario.entrada,
        extraOptions?.toleranciaAntes ?? 29,
        extraOptions?.toleranciaDespues ?? 14
      );

      let msgRetardo = '';
      if (evalEnt.status === 'retardo') {
        inc = 'Retardo';
        cls = 'row-warning';
        msgRetardo = `⏱️ Retardo (+${evalEnt.minutosDiff} min · Entrada prog.: ${normHorario.entrada})`;
      } else if (evalEnt.status === 'retardo_excesivo') {
        inc = 'Retardo Excesivo';
        cls = 'row-warning';
        msgRetardo = `⏱️ Retardo excesivo (+${evalEnt.minutosDiff} min · Entrada prog.: ${normHorario.entrada})`;
      } else {
        inc = nombreFestivo ? 'Festivo' : 'Asistencia';
        cls = 'row-success';
      }

      let msgExtra = '';
      if (hExtra > 0) {
        if (isRST && normHorario) {
          const mSalEsperada = timeToMinutes(normHorario.salida);
          const mSalReal = timeToMinutes(sal);
          let diffMin = mSalReal - mSalEsperada;
          if (diffMin < -720) diffMin += 1440;
          if (diffMin > 0) {
            const hExceso = Math.floor(diffMin / 60);
            const mExceso = diffMin % 60;
            const excesoTexto = hExceso > 0 ? `${hExceso}h ${mExceso}min` : `${mExceso}min`;
            msgExtra = `⏰ Tiempo extra: +${excesoTexto} después de su salida (${normHorario.salida}) · Computable: ${hExtra.toFixed(2)} hrs`;
          } else {
            msgExtra = `⏰ Tiempo extra detectado (${hExtra.toFixed(2)} hrs)`;
          }
        } else {
          msgExtra = `⏰ Tiempo extra detectado (${hExtra.toFixed(2)} hrs)`;
        }
      }

      const msgFestivo = nombreFestivo ? `🎉 Día festivo oficial laborado (${nombreFestivo})` : '';
      msg = [msgFestivo, msgRetardo, msgExtra].filter(Boolean).join(' | ');
    }
  } else if (tieneEnt !== tieneSal) {
    if (normHorario === null) {
      // Checada única en día de descanso (ej. Sábado de tiempo extra con 1 checada faltante)
      huerfana = true;
      inc = 'Tiempo Extra';
      cls = 'row-warning';
      msg = !tieneEnt
        ? `⏰ Día de descanso con Tiempo Extra: falta checada de entrada (Salida registrada: ${sal}) — captura la hora faltante o usa Switch`
        : `⏰ Día de descanso con Tiempo Extra: falta checada de salida (Entrada registrada: ${ent}) — captura la hora faltante o usa Switch`;
    } else {
      huerfana = true;
      inc = 'Asistencia';
      cls = 'row-warning';
      const refHorario = ` (Horario: ${normHorario.entrada}-${normHorario.salida})`;
      msg = !tieneEnt
        ? `⚠️ Falta checada de entrada${refHorario} — requiere Formato de Checada`
        : `⚠️ Falta checada de salida${refHorario} — requiere Formato de Checada`;
    }
  } else {
    // Sin ninguna de las 2 checadas
    if (getFestivoOficial(isoDate)) {
      inc = 'Festivo';
      cls = 'row-default';
      msg = '';
    } else if (normHorario === null) {
      inc = 'Descanso';
      cls = 'row-default';
      msg = '';
    } else if (normHorario) {
      // Es un día laboral según la programación de horarios y no tiene ninguna de las 2 checadas
      cls = 'row-warning';
      msg = `⚠️ Sin checadas en día laboral (${normHorario.entrada}-${normHorario.salida}) — ¿Generar Formato o es Falta?`;
    }
  }

  // Aplicar vacaciones/permisos omitiendo cualquier texto de Falta Injustificada (FINJ)
  const vcaClean = (vca || '').trim();
  const vcaUpper = vcaClean.toUpperCase();
  const esFINJ =
    vcaUpper === 'FINJ' ||
    vcaUpper.includes('FALTA') ||
    vcaUpper === 'FI';

  if (vcaClean && !esFINJ) {
    inc = vcaUpper.includes('VAC') ? 'Vacaciones' : vcaClean;
    cls = 'row-default';
    msg = '';
    huerfana = false;
    if (vcaUpper.includes('VAC') || vcaUpper.includes('INCAP')) {
      hNormal = 0;
      hExtra = 0;
    }
  }

  const tipoJornada: TipoJornadaLFT | undefined = normHorario
    ? clasificarJornadaLFT(normHorario).tipo
    : undefined;

  return {
    hNormal,
    hExtra,
    incidencia: inc,
    advertencia: msg,
    huerfana,
    rowClass: cls,
    tipoJornada,
  };
}

export interface EngineRunOptions {
  jornadaBase?: number; // default: 8.0
  modoLectura?: ReadingMode;
  minutosRebote?: number;
  overtimeRules?: OvertimeRulesConfig;
  toleranciaAntes?: number;
  toleranciaDespues?: number;
  comidaDefault?: number;
}

/**
 * Motor central de asistencia: calcula los días, horas normales/extras, incidencias
 * y alertas para la lista de empleados en el periodo solicitado.
 */
export function generarReporteAsistencia(
  empleados: Employee[],
  eventosDB: EventsDB,
  vacacionesDB: Record<string, Record<string, string>>,
  horariosDB: Record<string, ScheduleConfig>,
  startISO: string,
  endISO: string,
  options: EngineRunOptions = {}
): {
  reportes: EmployeeReport[];
  resumen: PayrollSummary;
} {
  const jornadaBase = options.jornadaBase ?? 8.0;
  const minutosRebote = options.minutosRebote ?? 15;
  const fechasRango = getDateRangeISO(startISO, endISO);

  // Registro temporal de checadas específicas ("empId|isoDate|hora") ya usadas como salida
  // de un turno nocturno del día anterior para no duplicarlas al día siguiente.
  const horasConsumidasNocturnas = new Set<string>();

  const empleadosActivos = empleados.filter(isEmployeeActive);
  const reportes: EmployeeReport[] = [];
  const resumen: PayrollSummary = {
    totalHoras: 0,
    totalHorasExtra: 0,
    totalFaltas: 0,
    totalVac: 0,
    totalRetardos: 0,
    totalRetardosExcesivos: 0,
    totalEmpleados: empleadosActivos.length,
    tasaCumplimiento: 100,
    promedioHoras: 0,
    asistenciasPerfectas: 0,
    incidenciasConteo: {}
  };

  let totalDiasAuditoria = 0;

  empleadosActivos.forEach(emp => {
    let sumNormal = 0;
    let sumExtra = 0;
    let countAsistencia = 0;
    let countFalta = 0;
    let countRetardo = 0;

    const diasProcesados: ProcessedDay[] = [];
    const horarioRefEmpleado = getReferenceScheduleForEmployee(horariosDB, emp.horario);

    // Pre-verificar si el primer día del rango (startISO) tiene una checada matutina de salida
    // que pertenece al turno nocturno iniciado la noche anterior (startISO - 1).
    if (fechasRango.length > 0 && horarioRefEmpleado?.cruzaMedianoche) {
      const primeraFecha = fechasRango[0];
      const prevFecha = addDaysToISO(primeraFecha, -1);
      const evPrev = eventosDB[emp.id]?.[prevFecha];
      const evPrimera = eventosDB[emp.id]?.[primeraFecha];
      const evSegunda = fechasRango.length > 1 ? eventosDB[emp.id]?.[fechasRango[1]] : undefined;

      if (evPrimera) {
        const crudosPrimera = ensureRegistrosCrudos(evPrimera);
        const efectivasPrimera = filtrarRebotesChecadas(crudosPrimera, minutosRebote);
        const salidasMananaPrimera = efectivasPrimera.filter(
          r => !esChecadaDeEntradaNocturna(r.hora, horarioRefEmpleado)
        );
        const entradasNochePrimera = efectivasPrimera.filter(
          r => esChecadaDeEntradaNocturna(r.hora, horarioRefEmpleado)
        );

        const prevTuvoEntradaNoche = evPrev
          ? filtrarRebotesChecadas(ensureRegistrosCrudos(evPrev), minutosRebote).some(r =>
              esChecadaDeEntradaNocturna(r.hora, horarioRefEmpleado)
            )
          : false;

        const segundaTieneSalidaManana = evSegunda
          ? filtrarRebotesChecadas(ensureRegistrosCrudos(evSegunda), minutosRebote).some(
              r => !esChecadaDeEntradaNocturna(r.hora, horarioRefEmpleado)
            )
          : false;

        // Si el día previo tuvo entrada nocturna, o si el primer día tiene tanto salida matutina (06:00)
        // como entrada nocturna (22:00) y el segundo día tiene su propia salida matutina (06:00),
        // la salida matutina del primer día corresponde al cierre del turno de la noche anterior.
        if (salidasMananaPrimera.length > 0 && (prevTuvoEntradaNoche || (entradasNochePrimera.length > 0 && segundaTieneSalidaManana))) {
          const salConsumida = elegirHoraMasCercana(
            salidasMananaPrimera.map(r => r.hora),
            horarioRefEmpleado.salida,
            'primera'
          );
          crudosPrimera.forEach(r => {
            if (Math.abs(timeToMinutes(r.hora) - timeToMinutes(salConsumida)) <= minutosRebote) {
              horasConsumidasNocturnas.add(`${emp.id}|${primeraFecha}|${r.hora}`);
            }
          });
        }
      }
    }

    fechasRango.forEach(isoF => {
      totalDiasAuditoria++;
      const dayOfWeek = getDayOfWeekFromISO(isoF);
      const dayName = NOMBRES_DIAS_CORTO[dayOfWeek];
      const ev: DayEventStore | undefined = eventosDB[emp.id]?.[isoF];
      const vca: string | undefined = vacacionesDB[emp.id]?.[isoF];

      const horarioProgramado = getScheduleForDay(horariosDB, emp.horario, dayOfWeek);

      // Obtener todas las checadas crudas de hoy que NO hayan sido consumidas por la salida nocturna de ayer
      const crudosHoy = (ev ? ensureRegistrosCrudos(ev) : []).filter(
        r => !horasConsumidasNocturnas.has(`${emp.id}|${isoF}|${r.hora}`)
      );
      const efectivasHoy = filtrarRebotesChecadas(crudosHoy, minutosRebote);

      // Determinar si este día opera como turno nocturno:
      // 1) Porque el horario programado de hoy cruza medianoche, o
      // 2) Porque el empleado es de turno nocturno (horarioRefEmpleado.cruzaMedianoche) y entró en la noche de un día de descanso (ej. Domingo 22:00 para amanecer Lunes 06:00)
      const horarioNocturnoActivo: DaySchedule | null =
        horarioProgramado && horarioProgramado.cruzaMedianoche
          ? horarioProgramado
          : !horarioProgramado &&
            horarioRefEmpleado?.cruzaMedianoche &&
            efectivasHoy.some(r => esChecadaDeEntradaNocturna(r.hora, horarioRefEmpleado))
          ? horarioRefEmpleado
          : null;

      const esNocturno = Boolean(horarioNocturnoActivo);

      let ent = '--:--';
      let sal = '--:--';

      if (esNocturno && horarioNocturnoActivo) {
        // TURNO NOCTURNO (ej. Entrada 22:00, Salida 06:00):
        // 1. Entrada hoy por la tarde/noche (cercana a horarioNocturnoActivo.entrada).
        // JAMÁS colocar una checada matutina (ej. 06:00 AM) en la columna de Entrada.
        const candidatasNocheHoy = efectivasHoy.filter(r =>
          esChecadaDeEntradaNocturna(r.hora, horarioNocturnoActivo)
        );
        const candidatasMananaHoy = efectivasHoy.filter(
          r => !esChecadaDeEntradaNocturna(r.hora, horarioNocturnoActivo)
        );

        if (candidatasNocheHoy.length > 0) {
          ent = elegirHoraMasCercana(
            candidatasNocheHoy.map(r => r.hora),
            horarioNocturnoActivo.entrada,
            'ultima'
          );
        }

        // 2. Buscar Salida en la mañana del día siguiente (isoF + 1)
        const isoSiguiente = addDaysToISO(isoF, 1);
        const evSiguiente = eventosDB[emp.id]?.[isoSiguiente];
        if (evSiguiente && ent !== '--:--') {
          const crudosManana = ensureRegistrosCrudos(evSiguiente).filter(
            r => !horasConsumidasNocturnas.has(`${emp.id}|${isoSiguiente}|${r.hora}`)
          );
          const efectivasManana = filtrarRebotesChecadas(crudosManana, minutosRebote);
          const candidatasMananaSig = efectivasManana.filter(
            r => !esChecadaDeEntradaNocturna(r.hora, horarioNocturnoActivo)
          );

          if (candidatasMananaSig.length > 0) {
            sal = elegirHoraMasCercana(
              candidatasMananaSig.map(r => r.hora),
              horarioNocturnoActivo.salida,
              'primera'
            );
            // Marcar esa checada matutina de mañana (y sus rebotes cercanos) como consumida
            crudosManana.forEach(r => {
              if (Math.abs(timeToMinutes(r.hora) - timeToMinutes(sal)) <= minutosRebote) {
                horasConsumidasNocturnas.add(`${emp.id}|${isoSiguiente}|${r.hora}`);
              }
            });
          }
        }

        // 3. Respaldo si no hubo checada matutina en isoF + 1 (ej. último día del archivo Excel cargado,
        // o día donde solo quedó registrada la salida matutina en la misma fecha):
        // Si hoy hay una checada matutina no consumida (ej. 06:00 AM), colocarla SIEMPRE en Salida (`sal`), nunca en Entrada.
        if (sal === '--:--' && candidatasMananaHoy.length > 0) {
          sal = elegirHoraMasCercana(
            candidatasMananaHoy.map(r => r.hora),
            horarioNocturnoActivo.salida,
            'primera'
          );
        }
      } else if (efectivasHoy.length > 0) {
        // TURNO DIURNO / VESPERTINO NORMAL (con soporte completo para mezclas ENT/SNT + RST)
        if (efectivasHoy.length === 1) {
          // Solo quedó 1 checada hoy: clasificar si es Entrada o Salida comparando con su horario
          const unica = efectivasHoy[0];
          const posicion = clasificarChecadaUnica(unica, horarioProgramado, horarioRefEmpleado);
          if (posicion === 'salida') {
            ent = '--:--';
            sal = unica.hora;
          } else {
            ent = unica.hora;
            sal = '--:--';
          }
        } else {
          // Hay 2 o más checadas hoy: usar las consolidadas si están disponibles y en orden cronológico,
          // o tomar primera y última de efectivasHoy
          const entCons = ev?.entradaFinal && efectivasHoy.some(r => r.hora === ev.entradaFinal)
            ? ev.entradaFinal
            : null;
          const salCons = ev?.salidaFinal && efectivasHoy.some(r => r.hora === ev.salidaFinal)
            ? ev.salidaFinal
            : null;

          if (entCons && salCons && entCons !== salCons) {
            if (timeToMinutes(entCons) <= timeToMinutes(salCons)) {
              ent = entCons;
              sal = salCons;
            } else {
              ent = salCons;
              sal = entCons;
            }
          } else {
            const horasOrdenadas = sortHoursNumerically(efectivasHoy.map(r => r.hora));
            ent = horasOrdenadas[0];
            sal = horasOrdenadas[horasOrdenadas.length - 1];
          }
        }
      }

      const metricas = calcularMetricasDia(
        ent,
        sal,
        horarioProgramado,
        jornadaBase,
        Boolean(ev?.isRST),
        vca,
        isoF,
        Boolean(emp.horario),
        options.overtimeRules,
        {
          toleranciaAntes: options.toleranciaAntes,
          toleranciaDespues: options.toleranciaDespues,
          comidaDefault: options.comidaDefault,
        }
      );

      if (metricas.incidencia.toLowerCase().includes('vacacion')) {
        resumen.totalVac++;
      }

      if (metricas.incidencia === 'Asistencia') {
        countAsistencia++;
      } else if (metricas.incidencia.toUpperCase().includes('FALTA')) {
        countFalta++;
        resumen.totalFaltas++;
      } else if (metricas.incidencia.toUpperCase().includes('RETARDO')) {
        countRetardo++;
        resumen.totalRetardos++;
        if (metricas.incidencia.toUpperCase().includes('EXCESIVO')) {
          resumen.totalRetardosExcesivos++;
        }
      }

      sumNormal += metricas.hNormal;
      // El total de horas extras empieza en 0 y se suma conforme se van autorizando los días de tiempo extra
      sumExtra += 0;

      if (metricas.incidencia) {
        resumen.incidenciasConteo[metricas.incidencia] =
          (resumen.incidenciasConteo[metricas.incidencia] || 0) + 1;
      }

      diasProcesados.push({
        isoDate: isoF,
        dayName,
        dayOfWeek,
        entrada: ent,
        salida: sal,
        entradaOriginal: ent,
        salidaOriginal: sal,
        hNormal: metricas.hNormal,
        hExtra: metricas.hExtra,
        incidencia: metricas.incidencia,
        advertencia: metricas.advertencia,
        huerfana: metricas.huerfana,
        rowClass: metricas.rowClass,
        horarioProgramado,
        registrosCrudosDia: crudosHoy,
        tipoJornada: metricas.tipoJornada,
      });
    });

    const esPerfecta = countFalta === 0 && countRetardo === 0 && countAsistencia > 0;
    if (esPerfecta) {
      resumen.asistenciasPerfectas++;
    }

    resumen.totalHoras += sumNormal;
    resumen.totalHorasExtra += sumExtra;

    reportes.push({
      empleado: emp,
      dias: diasProcesados,
      totalNormal: sumNormal,
      totalExtra: sumExtra,
      asistencias: countAsistencia,
      faltas: countFalta,
      retardos: countRetardo,
      asistenciaPerfecta: esPerfecta
    });
  });

  if (empleadosActivos.length > 0) {
    resumen.promedioHoras = Number((resumen.totalHoras / empleadosActivos.length).toFixed(2));
    const tasaFaltas = (resumen.totalFaltas / Math.max(1, totalDiasAuditoria)) * 100;
    resumen.tasaCumplimiento = Number(Math.max(0, 100 - tasaFaltas).toFixed(1));
  }

  return { reportes, resumen };
}

/**
 * Determina el código de horario vigente de un empleado consultando `asignaciones`, `empleadosDB` y el propio registro.
 */
export function resolveEmployeeScheduleCode(
  emp: Employee,
  horariosDB: Record<string, ScheduleConfig>,
  asignaciones?: Record<string, string>,
  empleadosDB?: Record<string, Employee>
): string {
  const normId = normalizeEmployeeId(emp.id);
  const rawId = (emp.id || '').trim();
  const parsedNum = parseInt(rawId, 10);
  const shortId = !isNaN(parsedNum) ? String(parsedNum) : '';

  const candidates = [
    asignaciones?.[normId],
    asignaciones?.[rawId],
    shortId ? asignaciones?.[shortId] : undefined,
    empleadosDB?.[normId]?.horario,
    empleadosDB?.[rawId]?.horario,
    shortId ? empleadosDB?.[shortId]?.horario : undefined,
    emp.horario,
  ];

  for (const c of candidates) {
    const resolved = resolveScheduleCodeInCatalog(horariosDB, c);
    if (resolved) return resolved;
  }
  return '';
}

function areDaySchedulesEqual(a: DaySchedule | null | undefined, b: DaySchedule | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.entrada === b.entrada &&
    a.salida === b.salida &&
    (a.comida ?? 60) === (b.comida ?? 60) &&
    Boolean(a.cruzaMedianoche) === Boolean(b.cruzaMedianoche)
  );
}

/**
 * Sincroniza una lista existente de `EmployeeReport[]` (proveniente de memoria, servidor, localStorage o snapshot de dispersión)
 * contra el catálogo vigente de `horariosDB` y `asignaciones`, garantizando que `horarioProgramado`, `hNormal`, `hExtra`,
 * `totalNormal` y `totalExtra` correspondan exactamente al horario asignado al colaborador, sin necesitar recargar `eventosDB`.
 */
export function sincronizarReportesConHorarios(
  reportes: EmployeeReport[],
  horariosDB: Record<string, ScheduleConfig>,
  asignaciones: Record<string, string> = {},
  empleadosDB: Record<string, Employee> = {},
  vacacionesDB: Record<string, Record<string, string>> = {},
  options: EngineRunOptions = {}
): EmployeeReport[] {
  if (!Array.isArray(reportes) || reportes.length === 0) return reportes;
  const jornadaBase = options.jornadaBase ?? 8.0;

  return reportes
    .filter(rep => {
      const normId = normalizeEmployeeId(rep.empleado.id);
      const dbEmp = empleadosDB[normId] || empleadosDB[rep.empleado.id];
      if (dbEmp && !isEmployeeActive(dbEmp)) return false;
      return isEmployeeActive(rep.empleado);
    })
    .map(rep => {
    const normId = normalizeEmployeeId(rep.empleado.id);
    const dbEmp = empleadosDB[normId] || empleadosDB[rep.empleado.id];
    const effectiveCode = resolveEmployeeScheduleCode(rep.empleado, horariosDB, asignaciones, empleadosDB);

    const updatedEmpleado: Employee = {
      ...rep.empleado,
      ...(dbEmp
        ? {
            nombre: dbEmp.nombre || rep.empleado.nombre,
            jefe: dbEmp.jefe || rep.empleado.jefe,
            status: dbEmp.status || rep.empleado.status,
            fechaBaja: dbEmp.fechaBaja,
          }
        : {}),
      id: normId || rep.empleado.id,
      horario: effectiveCode,
    };

    let sumNormal = 0;
    let sumExtra = 0;
    let countAsist = 0;
    let countFaltas = 0;
    let countRetardos = 0;

    const updatedDias: ProcessedDay[] = (rep.dias || []).map(d => {
      const dayOfWeek = typeof d.dayOfWeek === 'number' ? d.dayOfWeek : getDayOfWeekFromISO(d.isoDate);
      const expectedHorario = getScheduleForDay(horariosDB, effectiveCode, dayOfWeek);
      const scheduleChanged = !areDaySchedulesEqual(d.horarioProgramado, expectedHorario);
      const vca = vacacionesDB[updatedEmpleado.id]?.[d.isoDate] || vacacionesDB[rep.empleado.id]?.[d.isoDate];
      const hasRST = Array.isArray(d.registrosCrudosDia) && d.registrosCrudosDia.some(r => r.codigo === 'RST');

      const metricas = calcularMetricasDia(
        d.entrada || '--:--',
        d.salida || '--:--',
        expectedHorario,
        jornadaBase,
        hasRST,
        vca,
        d.isoDate,
        Boolean(effectiveCode),
        options.overtimeRules,
        {
          toleranciaAntes: options.toleranciaAntes,
          toleranciaDespues: options.toleranciaDespues,
          comidaDefault: options.comidaDefault,
        }
      );

      const incUpper = (d.incidencia || '').toUpperCase();
      const tieneEntValida = Boolean(d.entrada && d.entrada !== '--:--');
      const tieneSalValida = Boolean(d.salida && d.salida !== '--:--');
      const tieneAmbasChecadas = tieneEntValida && tieneSalValida;
      const tieneAlgunaChecada = tieneEntValida || tieneSalValida;

      const isExplicitSupervisorAbsence =
        Boolean(d.modificadoPorSupervisor) &&
        (d.tipoModificacionSupervisor === 'falta_confirmada' ||
          incUpper.includes('FALTA') ||
          incUpper.includes('SIN GOCE') ||
          (d.incidencia === 'Descanso' && !tieneAlgunaChecada));

      const isVacationOrDisabilityWithoutPunches =
        !tieneAmbasChecadas &&
        (incUpper.includes('VACACIONES') || incUpper.includes('INCAPACIDAD'));

      const isExplicitSupervisorJustifiedWithoutBothPunches =
        Boolean(d.modificadoPorSupervisor) &&
        !isExplicitSupervisorAbsence &&
        !tieneAmbasChecadas &&
        (d.tipoModificacionSupervisor === 'formato_permiso' ||
          d.tipoModificacionSupervisor === 'formato_checada_sin_gafete' ||
          d.tipoModificacionSupervisor === 'checada_agregada' ||
          Boolean(d.incidencia));

      let nextHNormal = metricas.hNormal;
      let nextHExtra = metricas.hExtra;
      let nextIncidencia = metricas.incidencia;
      let nextAdvertencia = metricas.advertencia;
      let nextHuerfana = metricas.huerfana;
      let nextRowClass = metricas.rowClass;

      if (isExplicitSupervisorAbsence) {
        nextHNormal = 0;
        nextHExtra = 0;
        nextIncidencia = d.incidencia;
        nextAdvertencia = d.advertencia;
        nextHuerfana = false;
        nextRowClass = incUpper.includes('SIN GOCE') ? 'row-warning' : d.rowClass || 'row-danger';
      } else if (isExplicitSupervisorJustifiedWithoutBothPunches) {
        nextHNormal = isVacationOrDisabilityWithoutPunches
          ? 0
          : d.hNormal > 0
          ? d.hNormal
          : expectedHorario
          ? jornadaBase
          : 0;
        nextHExtra = isVacationOrDisabilityWithoutPunches ? 0 : d.hExtra || 0;
        nextIncidencia = d.incidencia || metricas.incidencia;
        nextAdvertencia = d.advertencia;
        nextHuerfana = false;
        nextRowClass = 'row-success';
      } else if (d.modificadoPorSupervisor) {
        // Tiene ambas checadas y fue modificado por el supervisor (ej. Checada sin Gafete, Permiso con checadas o Tiempo Extra en descanso):
        // usamos las horas calculadas con el horario vigente y preservamos la elección del supervisor.
        nextHNormal = expectedHorario === null ? 0 : metricas.hNormal > 0 ? metricas.hNormal : d.hNormal;
        nextHExtra = metricas.hExtra;
        nextIncidencia =
          expectedHorario === null && metricas.hExtra > 0
            ? 'Tiempo Extra'
            : d.incidencia && !d.incidencia.toUpperCase().includes('FALTA') && d.incidencia !== 'Descanso'
            ? d.incidencia
            : metricas.incidencia === 'Falta'
            ? 'Checada sin Gafete'
            : metricas.incidencia;
        nextAdvertencia = d.advertencia || metricas.advertencia;
        nextHuerfana = false;
        nextRowClass = d.rowClass || metricas.rowClass;
      }

      sumNormal += nextHNormal;
      if (d.horasExtrasAutorizadas === true) {
        sumExtra += nextHExtra;
      }

      const finalIncUp = (nextIncidencia || '').toUpperCase();
      if (
        nextIncidencia === 'Asistencia' ||
        (Boolean(d.modificadoPorSupervisor) &&
          !isExplicitSupervisorAbsence &&
          !finalIncUp.includes('RETARDO') &&
          nextHNormal > 0)
      ) {
        countAsist++;
      } else if (finalIncUp.includes('FALTA')) {
        countFaltas++;
      } else if (finalIncUp.includes('RETARDO')) {
        countRetardos++;
      }

      return {
        ...d,
        dayOfWeek,
        horarioProgramado: expectedHorario,
        hNormal: nextHNormal,
        hExtra: nextHExtra,
        incidencia: nextIncidencia,
        advertencia: nextAdvertencia,
        huerfana: nextHuerfana,
        rowClass: nextRowClass,
      };
    });

    const esPerfecta = countFaltas === 0 && countRetardos === 0 && countAsist > 0;

    return {
      ...rep,
      empleado: updatedEmpleado,
      dias: updatedDias,
      totalNormal: sumNormal,
      totalExtra: sumExtra,
      asistencias: countAsist,
      faltas: countFaltas,
      retardos: countRetardos,
      asistenciaPerfecta: esPerfecta,
    };
  });
}

