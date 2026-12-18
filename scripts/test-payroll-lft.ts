import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcularJornadaEsperadaHrs,
  calcularMetricasDia,
  clasificarJornadaLFT,
  generarReporteAsistencia,
} from '../src/core/attendanceEngine';
import {
  buildContpaqiPayrollData,
  DEFAULT_CONTPAQI_CONFIG,
} from '../src/services/contpaqiExportService';
import {
  FESTIVOS_OFICIALES,
  getFestivoOficial,
  getOfficialMexicanHolidaysForYear,
} from '../src/utils/calendarUtils';
import {
  DEFAULT_OVERTIME_RULES,
  LFT_STRICT_OVERTIME_RULES,
  type Employee,
  type EventsDB,
  type ScheduleConfig,
} from '../src/types/attendance';

test('N4: días festivos oficiales LFT Art. 74 dinámicos para cualquier año (incluyendo >2028 y 1 oct sexenal)', () => {
  // 2025 y 2028 (verificación de fechas existentes)
  assert.equal(getFestivoOficial('2025-02-03'), 'Día de la Constitución');
  assert.equal(getFestivoOficial('2028-11-20'), 'Revolución Mexicana');

  // 2029 (antes no existía en el objeto estático)
  assert.equal(getFestivoOficial('2029-01-01'), 'Año Nuevo');
  assert.equal(getFestivoOficial('2029-02-05'), 'Día de la Constitución');
  assert.equal(getFestivoOficial('2029-03-19'), 'Natalicio de Benito Juárez');
  assert.equal(getFestivoOficial('2029-05-01'), 'Día del Trabajo');
  assert.equal(getFestivoOficial('2029-09-16'), 'Día de la Independencia');
  assert.equal(getFestivoOficial('2029-11-19'), 'Revolución Mexicana');
  assert.equal(getFestivoOficial('2029-12-25'), 'Navidad');
  assert.equal(getFestivoOficial('2029-10-01'), undefined);

  // 2030 y 2036: incluye 1 de octubre por Transmisión del Poder Ejecutivo Federal
  assert.equal(getFestivoOficial('2030-10-01'), 'Transmisión del Poder Ejecutivo Federal');
  assert.equal(getFestivoOficial('2036-10-01'), 'Transmisión del Poder Ejecutivo Federal');
  assert.equal(getFestivoOficial('2031-10-01'), undefined);

  // Compatibilidad con índice FESTIVOS_OFICIALES[iso] vía Proxy
  assert.equal(FESTIVOS_OFICIALES['2030-10-01'], 'Transmisión del Poder Ejecutivo Federal');
  assert.equal(FESTIVOS_OFICIALES['2029-05-01'], 'Día del Trabajo');
  assert.equal(Object.keys(getOfficialMexicanHolidaysForYear(2030)).length, 8);
  assert.equal(Object.keys(getOfficialMexicanHolidaysForYear(2029)).length, 7);
});

test('N3: clasificarJornadaLFT distingue Diurna (8h), Mixta (7.5h) y Nocturna (7h) según Arts. 60 y 61 LFT', () => {
  // Diurna: 08:00 - 17:00 (0h nocturnas)
  const diurna = clasificarJornadaLFT({ entrada: '08:00', salida: '17:00', comida: 60 });
  assert.equal(diurna.tipo, 'diurna');
  assert.equal(diurna.maxHorasLegales, 8.0);
  assert.equal(diurna.horasNocturnas, 0);

  // Mixta: 14:00 - 22:30 (2.5h nocturnas entre 20:00 y 22:30 < 3.5h) -> máx 7.5h
  const mixta = clasificarJornadaLFT({ entrada: '14:00', salida: '22:30', comida: 30 });
  assert.equal(mixta.tipo, 'mixta');
  assert.equal(mixta.maxHorasLegales, 7.5);
  assert.equal(mixta.horasNocturnas, 2.5);

  // Nocturna por >= 3.5h en horario nocturno: 16:00 - 23:30 (3.5h nocturnas) -> máx 7.0h
  const nocturnaBorde = clasificarJornadaLFT({ entrada: '16:00', salida: '23:30', comida: 30 });
  assert.equal(nocturnaBorde.tipo, 'nocturna');
  assert.equal(nocturnaBorde.maxHorasLegales, 7.0);
  assert.equal(nocturnaBorde.horasNocturnas, 3.5);

  // Nocturna clásica cruzando medianoche: 22:00 - 06:00 (8h en ventana nocturna) -> máx 7.0h
  const nocturna = clasificarJornadaLFT({ entrada: '22:00', salida: '06:00', comida: 60, cruzaMedianoche: true });
  assert.equal(nocturna.tipo, 'nocturna');
  assert.equal(nocturna.maxHorasLegales, 7.0);

  // Con aplicarTopeLegalLFT=true, un turno mixto de 8h netas topa su jornada normal a 7.5h y genera 0.5h extra
  const turnoMixto8h = { entrada: '14:00', salida: '23:00', comida: 60 }; // 9h brutas - 1h comida = 8h netas, 3h nocturnas (mixta)
  assert.equal(calcularJornadaEsperadaHrs(turnoMixto8h, 1, 8, false), 8.0);
  assert.equal(calcularJornadaEsperadaHrs(turnoMixto8h, 1, 8, true), 7.5);

  const metricasMixta = calcularMetricasDia(
    '14:00',
    '23:00',
    turnoMixto8h,
    8,
    false,
    undefined,
    '2026-10-12',
    false,
    LFT_STRICT_OVERTIME_RULES
  );
  assert.equal(metricasMixta.tipoJornada, 'mixta');
  assert.equal(metricasMixta.hNormal, 7.5);
  assert.equal(metricasMixta.hExtra, 0.5);
});

test('N1: reglas LFT estrictas vs default y alertas de tiempo extra no autorizado en CONTPAQi', () => {
  const turno = { entrada: '08:00', salida: '17:00', comida: 60 };

  // 20 min extra: regla default (mínimo 30m) = 0h; regla estricta LFT (mínimo 1m) = 0.33h
  const defRes = calcularMetricasDia(
    '08:00',
    '17:20',
    turno,
    8,
    false,
    undefined,
    '2026-10-12',
    false,
    DEFAULT_OVERTIME_RULES
  );
  const lftRes = calcularMetricasDia(
    '08:00',
    '17:20',
    turno,
    8,
    false,
    undefined,
    '2026-10-12',
    false,
    LFT_STRICT_OVERTIME_RULES
  );
  assert.equal(defRes.hExtra, 0);
  assert.ok(lftRes.hExtra > 0.3 && lftRes.hExtra < 0.35, `Esperaba ~0.33h, obtuve ${lftRes.hExtra}`);

  // Reporte con 2h extra SIN autorización de supervisor
  const horariosDB: Record<string, ScheduleConfig> = {
    MAT: { nombre: 'Matutino', dias: { 0: null, 1: turno, 2: turno, 3: turno, 4: turno, 5: turno, 6: null } },
  };
  const empleados: Employee[] = [{ id: '00101', nombre: 'JUAN PEREZ', jefe: 'SUP A', horario: 'MAT' }];
  const eventosDB: EventsDB = {
    '00101': {
      '2026-10-12': {
        entradas: { '0': ['08:00'] },
        salidas: { '1': ['19:00'] },
        todas: ['08:00', '19:00'],
        rstHoras: [],
        registrosCrudos: [
          { hora: '08:00', codigo: 'ENT' },
          { hora: '19:00', codigo: 'SNT' },
        ],
        isRST: false,
        ret: false,
      },
    },
  };
  const { reportes } = generarReporteAsistencia(empleados, eventosDB, {}, horariosDB, '2026-10-12', '2026-10-12');

  // Por defecto (soloHorasExtrasAutorizadas=true): no exporta 1HE pero SÍ genera alerta en unapprovedOvertimeAlerts
  const soloAut = buildContpaqiPayrollData(reportes, 42, {}, DEFAULT_CONTPAQI_CONFIG);
  assert.equal(soloAut.formatRows.some(r => r.ruleId === 'HORAS_EXTRAS_DOBLES'), false);
  assert.equal(soloAut.unapprovedOvertimeAlerts.length, 1);
  assert.equal(soloAut.unapprovedOvertimeAlerts[0].horasExtra, 2);

  // Con soloHorasExtrasAutorizadas=false: exporta las 2h extra dobles aunque falte autorización
  const todoTE = buildContpaqiPayrollData(reportes, 42, {}, {
    ...DEFAULT_CONTPAQI_CONFIG,
    soloHorasExtrasAutorizadas: false,
  });
  const rowDobles = todoTE.formatRows.find(r => r.ruleId === 'HORAS_EXTRAS_DOBLES');
  assert.ok(rowDobles, 'Debe exportar HORAS_EXTRAS_DOBLES cuando soloHorasExtrasAutorizadas=false');
  assert.equal(rowDobles.totalOcurrenciasSemana, 2);
});

test('N2: CONTPAQi exporta Prima Dominical (Art. 71), Descanso Laborado (Art. 73), Festivo Laborado (Art. 75) y Dobles/Triples LFT', () => {
  const turno = { entrada: '08:00', salida: '17:00', comida: 60 };
  // Semana del lunes 2026-09-14 al domingo 2026-09-20 (Miércoles 16 sep = Festivo oficial; Sábado = Descanso; Domingo = Laboral)
  const horariosDB: Record<string, ScheduleConfig> = {
    DOM: {
      nombre: 'Con Domingo',
      dias: {
        0: turno, // Domingo programado (genera Prima Dominical)
        1: turno,
        2: turno,
        3: turno, // Miércoles 16 sep (Festivo oficial)
        4: turno,
        5: turno,
        6: null,  // Sábado descanso (si labora -> Descanso Laborado)
      },
    },
  };
  const empleados: Employee[] = [{ id: '00202', nombre: 'MARIA LOPEZ', jefe: 'SUP B', horario: 'DOM' }];
  const mk = (ent: string, sal: string) => ({
    entradas: { '0': [ent] },
    salidas: { '1': [sal] },
    todas: [ent, sal],
    rstHoras: [],
    registrosCrudos: [
      { hora: ent, codigo: 'ENT' },
      { hora: sal, codigo: 'SNT' },
    ],
    isRST: false,
    ret: false,
  });

  const eventosDB: EventsDB = {
    '00202': {
      '2026-09-14': mk('08:00', '21:00'), // Lun: 4h extra (3 dobles + 1 triple)
      '2026-09-15': mk('08:00', '20:00'), // Mar: 3h extra (3 dobles)
      '2026-09-16': mk('08:00', '20:00'), // Mié (Festivo): 3h extra (3 dobles) + Festivo Laborado
      '2026-09-17': mk('08:00', '19:00'), // Jue (4º día con extra): 2h extra -> todas Triples (cupo 9h y 3 días agotados)
      '2026-09-18': mk('08:00', '17:00'), // Vie: normal
      '2026-09-19': mk('08:00', '13:00'), // Sáb (Descanso): 5h laboradas -> Descanso Laborado + 5h Triples
      '2026-09-20': mk('08:00', '17:00'), // Dom: laborado -> Prima Dominical
    },
  };

  const { reportes } = generarReporteAsistencia(empleados, eventosDB, {}, horariosDB, '2026-09-14', '2026-09-20');
  // Autorizar horas extra en todos los días
  reportes[0].dias.forEach(d => {
    if (d.hExtra > 0) d.horasExtrasAutorizadas = true;
  });

  const out = buildContpaqiPayrollData(reportes, 38, {}, DEFAULT_CONTPAQI_CONFIG);
  const byRule = new Map(out.formatRows.map(r => [r.ruleId, r]));

  assert.equal(byRule.get('PRIMA_DOMINICAL')?.totalOcurrenciasSemana, 1);
  assert.equal(byRule.get('PRIMA_DOMINICAL')?.celdasPorFecha['2026-09-20'], '1PDOM');

  assert.equal(byRule.get('FESTIVO_LABORADO')?.totalOcurrenciasSemana, 1);
  assert.equal(byRule.get('FESTIVO_LABORADO')?.celdasPorFecha['2026-09-16'], '1FLAB');

  assert.equal(byRule.get('DESCANSO_LABORADO')?.totalOcurrenciasSemana, 1);
  assert.equal(byRule.get('DESCANSO_LABORADO')?.celdasPorFecha['2026-09-19'], '1DLAB');

  // Horas extra dobles: máx 9h (3 + 3 + 3)
  assert.equal(byRule.get('HORAS_EXTRAS_DOBLES')?.totalOcurrenciasSemana, 9);
  // Horas extra triples: 1 (lun) + 2 (jue) + 5 (sáb) = 8h
  assert.equal(byRule.get('HORAS_EXTRAS_TRIPLES')?.totalOcurrenciasSemana, 8);
});
