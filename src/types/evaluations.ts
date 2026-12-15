/**
 * Tipos y catálogos del módulo de Evaluaciones de Desempeño Anuales (CemenQtime).
 * Los 10 criterios de competencias y sus etiquetas replican el formato oficial
 * Formato_de_desempeño_2023.docx.
 */

export type EvaluationCompetencyId =
  | 'dominio_puesto'
  | 'multifuncionalidad'
  | 'calidad'
  | 'mejora_trabajo'
  | 'responsabilidad'
  | 'trabajo_equipo'
  | 'proactividad'
  | 'compromiso'
  | 'actitud_servicio'
  | 'adaptacion_cambio';

export type CompetencyScore = 1 | 0.5 | 0 | null;

export interface CompetencyDefinition {
  id: EvaluationCompetencyId;
  criterio: string;
  pregunta: string;
  labels: {
    '1': string;
    '0.5': string;
    '0': string;
  };
}

export const EVALUATION_COMPETENCIES: CompetencyDefinition[] = [
  {
    id: 'dominio_puesto',
    criterio: 'Dominio del puesto',
    pregunta: 'Cuenta con los conocimientos necesarios para desempeñar sus funciones',
    labels: { '1': 'Cumple', '0.5': 'Desarrollo', '0': 'No cumple' },
  },
  {
    id: 'multifuncionalidad',
    criterio: 'Multifuncionalidad',
    pregunta: 'Cuenta con la capacidad de cubrir otros puestos (iguales o ascendentes) cuando se requiere',
    labels: { '1': 'Cumple', '0.5': 'Desarrollo', '0': 'No cumple' },
  },
  {
    id: 'calidad',
    criterio: 'Calidad',
    pregunta: '¿Cómo califica la calidad de los trabajos entregados?',
    labels: { '1': 'Bueno', '0.5': 'Regular', '0': 'Malo' },
  },
  {
    id: 'mejora_trabajo',
    criterio: 'Mejora del trabajo',
    pregunta: 'Adquirió nuevas habilidades y conocimientos para aplicar a su trabajo.',
    labels: { '1': 'Realizado', '0.5': 'Inconcluso', '0': 'No se realizó' },
  },
  {
    id: 'responsabilidad',
    criterio: 'Responsabilidad',
    pregunta: 'Cumple con su trabajo en tiempo y forma.',
    labels: { '1': 'Siempre', '0.5': 'A veces', '0': 'Nunca' },
  },
  {
    id: 'trabajo_equipo',
    criterio: 'Trabajo en equipo',
    pregunta: 'Realiza su parte del trabajo para cumplir en las metas del equipo.',
    labels: { '1': 'Siempre', '0.5': 'A veces', '0': 'Nunca' },
  },
  {
    id: 'proactividad',
    criterio: 'Proactividad',
    pregunta: 'Toma la iniciativa en la solución de problemas sin que se le solicitara.',
    labels: { '1': 'Siempre', '0.5': 'A veces', '0': 'Nunca' },
  },
  {
    id: 'compromiso',
    criterio: 'Compromiso',
    pregunta: 'Cuenta con la disponibilidad de trabajar días festivos / tiempo extra cuando se requiere.',
    labels: { '1': 'Siempre', '0.5': 'A veces', '0': 'Nunca' },
  },
  {
    id: 'actitud_servicio',
    criterio: 'Actitud de servicio',
    pregunta: 'Mantiene un trato cordial y de servicio hacia las personas.',
    labels: { '1': 'Siempre', '0.5': 'A veces', '0': 'Nunca' },
  },
  {
    id: 'adaptacion_cambio',
    criterio: 'Adaptación al cambio',
    pregunta: 'Acepta realizar diferentes actividades, aunque implique salir de la rutina de su puesto.',
    labels: { '1': 'Siempre', '0.5': 'A veces', '0': 'Nunca' },
  },
];

export type IncidenceMetricKey = 'faltas' | 'incapacidades' | 'retardos' | 'permisos';

export const INCIDENCE_METRIC_LABELS: Record<IncidenceMetricKey, { label: string; excelCode: string }> = {
  faltas: { label: 'Faltas Injustificadas', excelCode: 'FI' },
  incapacidades: { label: 'Incapacidades', excelCode: 'INC_Int' },
  retardos: { label: 'Retardos', excelCode: 'RE' },
  permisos: { label: 'Permisos', excelCode: 'PCGyPSG' },
};

export interface IncidenceRuleBracket {
  min: number;
  max: number | null;
  puntos: number;
}

export type IncidenceScoringRules = Record<IncidenceMetricKey, IncidenceRuleBracket[]>;

export const DEFAULT_INCIDENCE_RULES: IncidenceScoringRules = {
  faltas: [
    { min: 0, max: 0, puntos: 5 },
    { min: 1, max: 1, puntos: 4 },
    { min: 2, max: 2, puntos: 3 },
    { min: 3, max: 3, puntos: 2 },
    { min: 4, max: 4, puntos: 1 },
    { min: 5, max: null, puntos: 0 },
  ],
  incapacidades: [
    { min: 0, max: 0, puntos: 5 },
    { min: 1, max: 1, puntos: 4 },
    { min: 2, max: 2, puntos: 3 },
    { min: 3, max: 3, puntos: 2 },
    { min: 4, max: 4, puntos: 1 },
    { min: 5, max: null, puntos: 0 },
  ],
  retardos: [
    { min: 0, max: 0, puntos: 5 },
    { min: 1, max: 2, puntos: 4 },
    { min: 3, max: 4, puntos: 3 },
    { min: 5, max: 6, puntos: 2 },
    { min: 7, max: 9, puntos: 1 },
    { min: 10, max: null, puntos: 0 },
  ],
  permisos: [
    { min: 0, max: 0, puntos: 5 },
    { min: 1, max: 2, puntos: 4 },
    { min: 3, max: 4, puntos: 3 },
    { min: 5, max: 6, puntos: 2 },
    { min: 7, max: 9, puntos: 1 },
    { min: 10, max: null, puntos: 0 },
  ],
};

export type EvaluationCampaignStatus = 'borrador' | 'activa' | 'cerrada';

export type SalaryPeriodicity = 'mensual' | 'quincenal' | 'semanal' | 'diario';

export const SALARY_PERIODICITY_LABELS: Record<SalaryPeriodicity, string> = {
  mensual: 'Mensual',
  quincenal: 'Quincenal',
  semanal: 'Semanal',
  diario: 'Diario',
};

export interface GerenciaCalibrationConfirmation {
  confirmadoPor: string;
  confirmadoPorId?: string;
  confirmadoEn: string;
  bolsaAutorizadaPesos: number;
  totalAsignadoPesos: number;
  comentarios?: string;
}

export interface CalibrationConfig {
  /** Porcentaje tope para calificación 100 (ej. 7 significa 7%) */
  topePorcentaje: number;
  /** Periodicidad en la que vienen expresados los sueldos en el Excel */
  periodicidadSueldo: SalaryPeriodicity;
  /** Si es true, los gerentes con permiso `calibracion` pueden ajustar porcentajes */
  abiertaParaGerentes: boolean;
  /** Catálogo Departamento -> Gerencia para asignar gerencias automáticamente */
  departamentoGerenciaMap?: Record<string, string>;
  /** Registro de gerencias que ya confirmaron y enviaron su calibración a RH */
  gerenciasConfirmadas?: Record<string, GerenciaCalibrationConfirmation>;
}

export const DEFAULT_CALIBRATION_CONFIG: CalibrationConfig = {
  topePorcentaje: 7,
  periodicidadSueldo: 'mensual',
  abiertaParaGerentes: false,
  departamentoGerenciaMap: {},
  gerenciasConfirmadas: {},
};

export type SectionReleaseMode = 'departamento' | 'supervisor' | 'gerencia';

export interface EvaluationSectionRelease {
  habilitada: boolean;
  fechaInicio?: string; // YYYY-MM-DD
  fechaFin?: string;    // YYYY-MM-DD
  liberadaEn?: string;
  liberadaPor?: string;
}

export interface EvaluationCampaign {
  id: string;
  nombre: string;
  anioEmision: number;
  anioIncidencias: number;
  status: EvaluationCampaignStatus;
  fechaLimite?: string;
  rules: IncidenceScoringRules;
  calibrationConfig?: CalibrationConfig;
  /** Liberación paulatina por secciones (Listas de Supervisor, Departamentos o Gerencias) */
  sectionReleaseEnabled?: boolean;
  sectionReleaseMode?: SectionReleaseMode;
  sectionReleases?: Record<string, EvaluationSectionRelease>;
  creadaPor: string;
  creadaEn: string;
  abiertaEn?: string;
  cerradaEn?: string;
  actualizadaEn?: string;
}

export function getRecordSectionKey(
  campaign: EvaluationCampaign,
  record: Pick<EmployeeEvaluationRecord, 'supervisor' | 'departamento' | 'area' | 'gerencia'>
): string {
  const mode: SectionReleaseMode = campaign.sectionReleaseMode || 'departamento';
  if (mode === 'supervisor') {
    return (record.supervisor || 'SIN LISTA').trim().toUpperCase();
  }
  if (mode === 'gerencia') {
    const dept = (record.departamento || record.area || '').trim();
    const mapped =
      record.gerencia ||
      campaign.calibrationConfig?.departamentoGerenciaMap?.[dept] ||
      campaign.calibrationConfig?.departamentoGerenciaMap?.[dept.toUpperCase()];
    return (mapped || 'SIN GERENCIA').trim().toUpperCase();
  }
  return (record.departamento || record.area || 'SIN DEPARTAMENTO').trim().toUpperCase();
}

export function getRecordSectionAccess(
  campaign: EvaluationCampaign,
  record: Pick<EmployeeEvaluationRecord, 'supervisor' | 'departamento' | 'area' | 'gerencia'>,
  todayISO: string = new Date().toISOString().slice(0, 10)
): {
  open: boolean;
  status: 'abierta' | 'pendiente' | 'programada' | 'vencida' | 'cerrada';
  sectionKey: string;
  reason: string;
  fechaInicio?: string;
  fechaFin?: string;
} {
  const sectionKey = getRecordSectionKey(campaign, record);
  if (campaign.status === 'cerrada') {
    return { open: false, status: 'cerrada', sectionKey, reason: 'Campaña cerrada' };
  }
  if (campaign.status !== 'activa') {
    return { open: false, status: 'pendiente', sectionKey, reason: 'Campaña en borrador' };
  }
  if (!campaign.sectionReleaseEnabled) {
    return { open: true, status: 'abierta', sectionKey, reason: 'Abierta' };
  }
  const rel = campaign.sectionReleases?.[sectionKey];
  if (!rel || !rel.habilitada) {
    return {
      open: false,
      status: 'pendiente',
      sectionKey,
      reason: `Sección "${sectionKey}" aún no liberada por RH`,
    };
  }
  if (rel.fechaInicio && todayISO < rel.fechaInicio) {
    return {
      open: false,
      status: 'programada',
      sectionKey,
      fechaInicio: rel.fechaInicio,
      fechaFin: rel.fechaFin,
      reason: `Programada del ${rel.fechaInicio}${rel.fechaFin ? ` al ${rel.fechaFin}` : ''}`,
    };
  }
  if (rel.fechaFin && todayISO > rel.fechaFin) {
    return {
      open: false,
      status: 'vencida',
      sectionKey,
      fechaInicio: rel.fechaInicio,
      fechaFin: rel.fechaFin,
      reason: `Periodo cerrado el ${rel.fechaFin}`,
    };
  }
  return {
    open: true,
    status: 'abierta',
    sectionKey,
    fechaInicio: rel.fechaInicio,
    fechaFin: rel.fechaFin,
    reason: rel.fechaFin ? `Abierta hasta ${rel.fechaFin}` : 'Abierta',
  };
}

export type EvaluationRecordStatus = 'pendiente' | 'en_progreso' | 'completada';

export interface EmployeeEvaluationIncidences {
  faltas: number;
  incapacidades: number;
  retardos: number;
  permisos: number;
}

export interface EmployeeEvaluationIncidenceScores {
  faltas: number;
  incapacidades: number;
  retardos: number;
  permisos: number;
  total: number;
  maxTotal: number;
  porcentaje: number;
}

export interface EmployeeEvaluationRecord {
  id: string;
  campaignId: string;
  empleadoId?: string;
  nombre: string;
  fechaIngreso: string;
  supervisor: string;
  puesto: string;
  area: string;
  /** Departamento del colaborador (puede mapearse a una Gerencia) */
  departamento?: string;
  /** Gerencia responsable de calibrar el incremento salarial */
  gerencia?: string;
  /** Sueldo base cargado privadamente por RH (nunca visible a supervisores) */
  sueldoActual?: number;
  /** Porcentaje ajustado manualmente por Gerencia (si es undefined, usa el % sugerido por evaluación) */
  porcentajeAjustado?: number;
  /** Comentario o justificación de Gerencia al ajustar el % */
  notaCalibracion?: string;
  calibradoPor?: string;
  calibradoEn?: string;
  justificacion: string;
  incidencias: EmployeeEvaluationIncidences;
  /** Incidencias personalizadas adicionales detectadas y mapeadas por RH desde Excel */
  incidenciasPersonalizadas?: Record<string, number>;
  puntajesIncidencias: EmployeeEvaluationIncidenceScores;
  competencias: Record<EvaluationCompetencyId, CompetencyScore>;
  puntajeCompetencias: number;
  porcentajeCompetencias: number;
  calificacionFinal: number;
  comentariosEvaluador?: string;
  status: EvaluationRecordStatus;
  fechaEvaluacion?: string;
  evaluadoPor?: string;
  evaluadoPorId?: string;
  reabiertaPor?: string;
  actualizadaEn: string;
}

export function createEmptyCompetencies(): Record<EvaluationCompetencyId, CompetencyScore> {
  return {
    dominio_puesto: null,
    multifuncionalidad: null,
    calidad: null,
    mejora_trabajo: null,
    responsabilidad: null,
    trabajo_equipo: null,
    proactividad: null,
    compromiso: null,
    actitud_servicio: null,
    adaptacion_cambio: null,
  };
}
