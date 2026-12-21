/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type UserRole = 'admin' | 'rh' | 'supervisor';

export type PortalModule = 
  | 'nomina'             // Módulo de Dispersión y Cálculo Global de Nómina
  | 'trabajar_listas'    // Módulo para Trabajar y Liberar Listas de Nómina Asignadas
  | 'empleados'          // Padrón Permanente de Empleados y Asignación de Listas (Multi-Empresa)
  | 'departamentos'      // Catálogo de Departamentos y Gerencias (Estructura Organizacional)
  | 'checadores'         // Centro de Relojes Checadores Biométricos (ZKTeco ADMS / TCP / LAN)
  | 'consulta_asistencias' // Consulta Individual y Auditoría de Asistencias (ZKTeco + WhatsApp + Horario)
  | 'semaforo'           // Semáforo de Nóminas y Monitoreo
  | 'incidencias'        // Bandeja de Incidencias
  | 'evaluaciones_admin' // Gestor / Distribuidor de Evaluaciones Anuales (RH)
  | 'evaluaciones'       // Evaluador de Desempeño (califica competencias de su equipo asignado)
  | 'calibracion'        // Calibración de Incrementos Salariales (Gerentes de Área)
  | 'contpaqi'           // Exportador CONTPAQi® Nóminas
  | 'tiempo_extra'       // Configuración de Reglas de Tiempo Extra
  | 'tiempo_limite'      // Configuración de Límite de Tiempo para Trabajar/Liberar Lista
  | 'plantillas_correo'  // Configuración de Mensajes de Correo y Alerta por Vencimiento
  | 'smtp_correo'        // Configuración de Credenciales SMTP para Correo Automático
  | 'usuarios';          // Administración de Usuarios, Roles y Permisos

export const ALL_PORTAL_MODULES: PortalModule[] = [
  'nomina',
  'trabajar_listas',
  'empleados',
  'departamentos',
  'checadores',
  'consulta_asistencias',
  'semaforo',
  'incidencias',
  'evaluaciones_admin',
  'evaluaciones',
  'calibracion',
  'contpaqi',
  'tiempo_extra',
  'tiempo_limite',
  'plantillas_correo',
  'smtp_correo',
  'usuarios',
];

export const PORTAL_MODULE_LABELS: Record<PortalModule, { short: string; title: string; description: string }> = {
  nomina: {
    short: 'Dispersión de Nómina',
    title: 'Módulo de Dispersión de Nómina',
    description: 'Cargar checadas, generar reporte global y dispersar las listas de nómina',
  },
  trabajar_listas: {
    short: 'Trabajar Listas',
    title: 'Módulo para Trabajar Listas',
    description: 'Revisar asistencia, justificar faltas, autorizar extras y liberar las listas asignadas',
  },
  empleados: {
    short: 'Empleados y Listas',
    title: 'Padrón de Empleados y Listas',
    description: 'Consultar qué lista tiene cada empleado, gestionar múltiples empresas y reasignar listas permanentemente',
  },
  departamentos: {
    short: 'Departamentos y Gerencias',
    title: 'Catálogo de Departamentos y Gerencias',
    description: 'Administrar departamentos de la empresa y asignar a qué Gerente responde cada departamento',
  },
  checadores: {
    short: 'Relojes Checadores',
    title: 'Centro de Relojes Checadores (ZKTeco)',
    description: 'Conectar checadores ZKTeco por ADMS, IP pública o agente local e importar checadas directo a nómina',
  },
  consulta_asistencias: {
    short: 'Consulta de Asistencias',
    title: 'Consulta de Asistencias y Checadas',
    description: 'Buscar cualquier empleado, ver sus checadas día por día (ZKTeco, WhatsApp y archivo) y validar contra su horario programado',
  },
  semaforo: {
    short: 'Semáforo',
    title: 'Semáforo de Nóminas',
    description: 'Monitoreo de liberación y dispersión semanal',
  },
  incidencias: {
    short: 'Incidencias',
    title: 'Bandeja de Incidencias',
    description: 'Solicitudes, permisos y validación de formatos',
  },
  evaluaciones_admin: {
    short: 'Distribuidor Evaluaciones (RH)',
    title: 'Gestor / Distribuidor de Evaluaciones (RH)',
    description: 'Crear campañas anuales, configurar equivalencias /20, importar Excel, distribuir a evaluadores y exportar resultados',
  },
  evaluaciones: {
    short: 'Evaluador de Desempeño',
    title: 'Evaluador de Desempeño',
    description: 'Evaluar las 10 competencias de sus colaboradores asignados y descargar formatos oficiales PDF',
  },
  calibracion: {
    short: 'Calibración Salarial (Gerencia)',
    title: 'Calibración de Incrementos Salariales (Gerencia)',
    description: 'Ajustar porcentajes de incremento de las Gerencias asignadas respetando la bolsa total en pesos',
  },
  contpaqi: {
    short: 'CONTPAQi',
    title: 'CONTPAQi® Nóminas',
    description: 'Exportador y layout con claves de incidencias',
  },
  tiempo_extra: {
    short: 'Tiempo Extra',
    title: 'Configuración de Tiempo Extra',
    description: 'Definir desde cuántos minutos cuenta el tiempo extra y descartar llegadas anticipadas',
  },
  tiempo_limite: {
    short: 'Tiempo Límite',
    title: 'Límite de Tiempo para Trabajar Lista',
    description: 'Definir el plazo (por horas) para que supervisores liberen su nómina',
  },
  plantillas_correo: {
    short: 'Mensajes y Alertas',
    title: 'Mensajes de Correo y Alerta por Vencimiento',
    description: 'Personalizar el mensaje al dispersar nómina y la alerta automática antes de vencer el plazo',
  },
  smtp_correo: {
    short: 'Correo SMTP',
    title: 'Credenciales de Correo SMTP',
    description: 'Configurar servidor, puerto, usuario y clave para alertas por email',
  },
  usuarios: {
    short: 'Usuarios y Accesos',
    title: 'Administración de Usuarios y Roles',
    description: 'Crear credenciales, asignar rol de Administrador General, listas y módulos',
  },
};

export interface DepartmentRecord {
  id: string;
  nombre: string;
  /** ID del PortalUser marcado como Gerente al que responde este departamento */
  gerenteUserId?: string;
  /** Snapshot del nombre del Gerente (por si se consulta sin cruzar ID) */
  gerenteNombre?: string;
  /** Nombre de la Gerencia (ej. "Producción", "Seguridad") */
  gerenciaNombre?: string;
  descripcion?: string;
  actualizadoEn?: string;
}

export interface PortalUser {
  id: string;
  name: string;
  username?: string;      // Usuario para login (ej. "oscar", "00615", "admin")
  password?: string;      // Contraseña de acceso al portal
  email: string;
  role: UserRole;
  employeeId?: string;    // Formato de 5 dígitos (ej: "00615")
  // Módulos específicos a los que este usuario tiene permiso de entrar
  allowedModules?: PortalModule[];
  // Lista principal de supervisor asignada en el catálogo de empleados
  supervisorName?: string;
  // Todas las listas de nómina que este usuario tiene asignadas para trabajar
  assignedLists?: string[];
  // Indica si este usuario es Gerente de Área (alimenta el catálogo oficial de Gerentes)
  isGerente?: boolean;
  // Nombre de la Gerencia que encabeza este usuario (ej. "Producción", "Seguridad")
  gerenciaNombre?: string;
  // Gerencias asignadas para el módulo de Calibración de Incrementos Salariales
  assignedGerencias?: string[];
  // Si este supervisor está supliendo a otro por vacaciones, a quién suple
  delegatedSupervisor?: string;
  active: boolean;
  notes?: string;
  // Soporte multi-rol: si un usuario tiene varios roles (ej. ['admin', 'supervisor']),
  // al iniciar sesión elige con cuál rol ingresar. `role` siempre refleja el rol activo o principal.
  roles?: UserRole[];
  // Seguridad de acceso: invitación por correo, cambio obligatorio en primer login y 2FA (OTP)
  mustChangePassword?: boolean;
  invitedAt?: string;
  twoFactorEnabled?: boolean;
  twoFactorMethod?: 'totp' | 'email';
}

export function getUserRoles(user: Pick<PortalUser, 'role' | 'roles'> | null | undefined): UserRole[] {
  if (!user) return [];
  const raw = Array.isArray(user.roles) && user.roles.length > 0 ? user.roles : [user.role];
  const valid: UserRole[] = [];
  for (const r of raw) {
    if ((r === 'admin' || r === 'rh' || r === 'supervisor') && !valid.includes(r)) {
      valid.push(r);
    }
  }
  return valid.length > 0 ? valid : [user.role || 'supervisor'];
}

/**
 * Obtiene los módulos permitidos para un usuario, garantizando que cualquier usuario con rol 'admin'
 * tenga exactamente todos los accesos del usuario Administrador General, y separando claramente
 * el módulo de Dispersión de Nómina ('nomina') del módulo para Trabajar Listas ('trabajar_listas').
 */
export function getUserAllowedModules(user: PortalUser): PortalModule[] {
  if (user.id === 'user_admin' || user.role === 'admin') {
    return [...ALL_PORTAL_MODULES];
  }
  if (Array.isArray(user.allowedModules) && user.allowedModules.length > 0) {
    // Migración transparente para supervisores guardados antes de separar 'nomina' y 'trabajar_listas'
    if (
      user.role === 'supervisor' &&
      !user.allowedModules.includes('trabajar_listas') &&
      user.allowedModules.length === 2 &&
      user.allowedModules.includes('nomina') &&
      user.allowedModules.includes('incidencias')
    ) {
      return ['trabajar_listas', 'incidencias', 'evaluaciones'];
    }
    const extra: PortalModule[] = [];
    // Migración transparente: usuarios RH o con permiso de Dispersión ('nomina') obtienen acceso al Padrón ('empleados'), Departamentos ('departamentos'), Checadores ('checadores') y Consulta de Asistencias
    if (
      (user.role === 'rh' || user.allowedModules.includes('nomina')) &&
      !user.allowedModules.includes('empleados')
    ) {
      extra.push('empleados');
    }
    if (
      (user.role === 'rh' || user.allowedModules.includes('empleados') || user.allowedModules.includes('evaluaciones_admin')) &&
      !user.allowedModules.includes('departamentos')
    ) {
      extra.push('departamentos');
    }
    if (
      (user.role === 'rh' || user.allowedModules.includes('nomina')) &&
      !user.allowedModules.includes('checadores')
    ) {
      extra.push('checadores');
    }
    if (
      (user.role === 'rh' || user.allowedModules.includes('nomina') || user.allowedModules.includes('empleados')) &&
      !user.allowedModules.includes('consulta_asistencias')
    ) {
      extra.push('consulta_asistencias');
    }
    return extra.length > 0 ? [...user.allowedModules, ...extra] : user.allowedModules;
  }
  if (user.role === 'rh') {
    return [
      'nomina',
      'empleados',
      'departamentos',
      'checadores',
      'consulta_asistencias',
      'semaforo',
      'incidencias',
      'evaluaciones_admin',
      'evaluaciones',
      'calibracion',
      'contpaqi',
      'tiempo_extra',
      'tiempo_limite',
      'plantillas_correo',
      'smtp_correo',
    ];
  }
  return ['trabajar_listas', 'incidencias', 'evaluaciones'];
}

export function userHasModuleAccess(user: PortalUser, module: PortalModule): boolean {
  if (user.id === 'user_admin' || user.role === 'admin') return true;
  const mods = getUserAllowedModules(user);
  return mods.includes(module);
}

/**
 * Devuelve la lista oficial de Gerentes activos a partir de los usuarios marcados con `isGerente`.
 */
export function getGerentesFromUsers(users: PortalUser[]): PortalUser[] {
  return (users || [])
    .filter(u => u && u.active !== false && u.isGerente)
    .sort((a, b) => (a.gerenciaNombre || a.name).localeCompare(b.gerenciaNombre || b.name, 'es'));
}

/**
 * Construye un mapa Departamento -> Nombre de Gerencia a partir del catálogo oficial de Departamentos
 * y los usuarios marcados como Gerente.
 */
export function buildDepartmentGerenciaMap(
  departments: DepartmentRecord[],
  users: PortalUser[],
): Record<string, string> {
  const userById = new Map<string, PortalUser>();
  (users || []).forEach(u => userById.set(u.id, u));

  const map: Record<string, string> = {};
  (departments || []).forEach(dept => {
    const deptName = dept?.nombre?.trim();
    if (!deptName) return;
    const manager = dept.gerenteUserId ? userById.get(dept.gerenteUserId) : undefined;
    const gerenciaLabel =
      manager?.gerenciaNombre?.trim() ||
      dept.gerenciaNombre?.trim() ||
      manager?.name?.trim() ||
      dept.gerenteNombre?.trim() ||
      '';
    if (gerenciaLabel) {
      map[deptName] = gerenciaLabel;
    }
  });
  return map;
}

/**
 * Devuelve las Gerencias normalizadas (MAYÚSCULAS) asignadas a un usuario para calibración salarial,
 * incluyendo automáticamente su propia `gerenciaNombre` si está marcado como Gerente y las gerencias
 * de los departamentos que le reportan en `departmentsCatalog`.
 */
export function getUserAllowedGerencias(
  user: PortalUser,
  departments?: DepartmentRecord[],
): string[] {
  const list: string[] = Array.isArray(user.assignedGerencias) ? [...user.assignedGerencias] : [];
  if (user.isGerente) {
    if (user.gerenciaNombre?.trim()) list.push(user.gerenciaNombre.trim());
    if (user.name?.trim()) list.push(user.name.trim());
  }
  if (Array.isArray(departments)) {
    departments.forEach(d => {
      if (d.gerenteUserId === user.id) {
        if (d.gerenciaNombre?.trim()) list.push(d.gerenciaNombre.trim());
        if (d.nombre?.trim()) list.push(d.nombre.trim());
      }
    });
  }
  return Array.from(
    new Set(
      list
        .map(g => String(g || '').trim().toUpperCase())
        .filter(Boolean)
    )
  ).sort();
}

/**
 * Determina si el usuario tiene acceso al módulo de Evaluaciones Anuales
 * ya sea como Gestor/Distribuidor RH ('evaluaciones_admin'), Evaluador ('evaluaciones') o Gerente de Calibración ('calibracion').
 */
export function userHasAnyEvaluationAccess(user: PortalUser): boolean {
  return (
    userHasModuleAccess(user, 'evaluaciones_admin') ||
    userHasModuleAccess(user, 'evaluaciones') ||
    userHasModuleAccess(user, 'calibracion')
  );
}

/**
 * Determina si el usuario tiene acceso a al menos una sección del panel Administrativo / Configuración
 */
export function userHasAnyAdminPanelAccess(user: PortalUser): boolean {
  return (
    userHasModuleAccess(user, 'usuarios') ||
    userHasModuleAccess(user, 'tiempo_extra') ||
    userHasModuleAccess(user, 'tiempo_limite') ||
    userHasModuleAccess(user, 'plantillas_correo') ||
    userHasModuleAccess(user, 'smtp_correo')
  );
}

/**
 * Devuelve todas las listas de nómina (nombres de supervisor en el catálogo)
 * que un usuario tiene permiso de trabajar y liberar.
 */
export function getUserAllowedLists(user: PortalUser): string[] {
  const set = new Set<string>();
  if (user.supervisorName && user.supervisorName.trim()) {
    set.add(user.supervisorName.trim().toUpperCase());
  }
  if (Array.isArray(user.assignedLists)) {
    user.assignedLists.forEach(listName => {
      if (listName && listName.trim()) {
        set.add(listName.trim().toUpperCase());
      }
    });
  }
  if (user.delegatedSupervisor && user.delegatedSupervisor.trim()) {
    set.add(user.delegatedSupervisor.trim().toUpperCase());
  }
  return Array.from(set);
}

export type IncidentType = 
  | 'Vacaciones' 
  | 'Permiso con goce' 
  | 'Permiso sin goce' 
  | 'Cambio de horario'
  | 'Permiso de viaje'
  | 'Home Office'
  | 'Pase Médico' 
  | 'Incapacidad' 
  | 'Checado sin Gafete'
  | 'Otro';

export type CompanyFormatKey = 'Tiempo Extra' | IncidentType;

export interface CompanyFormatTemplateMeta {
  key: CompanyFormatKey;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedBy: string;
}

export const COMPANY_FORMAT_CATALOG: Array<{
  key: CompanyFormatKey;
  label: string;
  description: string;
  category: 'asistencia' | 'permisos' | 'ausencias';
}> = [
  {
    key: 'Tiempo Extra',
    label: 'Autorización de Tiempo Extra (TE)',
    description: 'Formato oficial para solicitar y autorizar horas extra del personal.',
    category: 'asistencia',
  },
  {
    key: 'Checado sin Gafete',
    label: 'Checado sin Gafete / Omisión de Checada',
    description: 'Justificante cuando un colaborador olvida su gafete o falta registro biométrico.',
    category: 'asistencia',
  },
  {
    key: 'Cambio de horario',
    label: 'Cambio de Horario / Turno',
    description: 'Solicitud de ajuste temporal o permanente de turno laboral.',
    category: 'asistencia',
  },
  {
    key: 'Permiso con goce',
    label: 'Permiso con Goce de Sueldo',
    description: 'Formato de permiso autorizado con goce salarial.',
    category: 'permisos',
  },
  {
    key: 'Permiso sin goce',
    label: 'Permiso sin Goce de Sueldo',
    description: 'Formato de permiso personal sin goce salarial.',
    category: 'permisos',
  },
  {
    key: 'Permiso de viaje',
    label: 'Permiso de Viaje / Comisión',
    description: 'Respaldo de comisión laboral o viaje de trabajo fuera de planta.',
    category: 'permisos',
  },
  {
    key: 'Home Office',
    label: 'Trabajo Remoto (Home Office)',
    description: 'Autorización para laborar en modalidad remota.',
    category: 'permisos',
  },
  {
    key: 'Vacaciones',
    label: 'Solicitud de Vacaciones',
    description: 'Formato oficial para programar y autorizar periodo vacacional.',
    category: 'ausencias',
  },
  {
    key: 'Pase Médico',
    label: 'Pase Médico / Consulta',
    description: 'Autorización de salida o consulta médica durante la jornada.',
    category: 'ausencias',
  },
  {
    key: 'Incapacidad',
    label: 'Entrega de Incapacidad (IMSS)',
    description: 'Carátula o formato interno de recepción de incapacidad médica.',
    category: 'ausencias',
  },
  {
    key: 'Otro',
    label: 'Otro / Justificación Especial',
    description: 'Formato comodín (ej. paternidad, matrimonio, defunción, etc.).',
    category: 'permisos',
  },
];

/**
 * Regla de negocio oficial para obligatoriedad de formato adjunto:
 * - OBLIGATORIO subir formato firmado:
 *   1. Vacaciones
 *   2. Permiso con goce
 *   3. Permiso de viaje
 *   4. Home Office
 *   5. Otro (Otra Justificación, ej. Permiso de Paternidad — además debe especificar el concepto)
 *   6. Checado sin Gafete CUANDO faltan las 2 checadas (sin entrada ni salida)
 * - OPCIONAL subir formato:
 *   1. Permiso sin goce
 *   2. Checado sin Gafete cuando solo falta 1 checada
 *   3. Cambio de horario, Pase Médico, Incapacidad
 */
export function doesIncidentRequireMandatoryFile(
  tipo: IncidentType,
  missingBothPunches = false
): boolean {
  switch (tipo) {
    case 'Vacaciones':
    case 'Permiso con goce':
    case 'Permiso de viaje':
    case 'Home Office':
    case 'Otro':
      return true;
    case 'Checado sin Gafete':
      return missingBothPunches;
    case 'Permiso sin goce':
    case 'Cambio de horario':
    case 'Pase Médico':
    case 'Incapacidad':
    default:
      return false;
  }
}

/**
 * Determina si una incidencia aprobada/registrada por el supervisor NO requiere validación de RH:
 * - Permiso sin goce
 * - Checado sin Gafete cuando solo falta 1 asistencia/checada (!missingBothPunches)
 * Todos los demás formatos (Vacaciones, Permiso con goce, Cambio de horario, Permiso de viaje,
 * Home Office, Pase Médico, Incapacidad, Otro y Checado sin Gafete cuando faltan las 2 checadas)
 * SÍ requieren revisión y validación por RH / Nóminas.
 */
export function doesIncidentSkipRHValidation(
  tipo: IncidentType,
  missingBothPunches = false
): boolean {
  if (tipo === 'Permiso sin goce') return true;
  if (tipo === 'Checado sin Gafete' && !missingBothPunches) return true;
  return false;
}

export type IncidentStatus = 'pendiente' | 'aprobada' | 'rechazada';

export interface IncidentRequest {
  id: string;
  solicitanteId: string;
  solicitanteNombre: string;
  solicitanteRol: UserRole;
  // Para quién es la incidencia:
  esParaMi: boolean;
  empleadoId: string;
  empleadoNombre: string;
  supervisorNombre: string;
  tipo: IncidentType;
  // Cuando tipo === 'Otro', especifica el concepto exacto (ej. "Permiso de Paternidad")
  especificacionOtro?: string;
  fechaInicio: string; // ISO YYYY-MM-DD
  fechaFin: string;    // ISO YYYY-MM-DD (o "INDEFINIDO" cuando esIndefinido === true)
  // Para Cambio de horario: indica si el cambio es indefinido / permanente y qué horario se solicita
  esIndefinido?: boolean;
  horarioSolicitado?: string;
  aplicadoEnSistemaRH?: boolean;
  // Indica si fue aprobada directamente por el supervisor sin requerir validación de RH
  autoAprobadaPorSupervisor?: boolean;
  motivo: string;
  status: IncidentStatus;
  fechaCreacion: string;
  revisadoPor?: string;
  fechaRevision?: string;
  notasResolucion?: string;
  // Hora de entrada/salida propuesta en caso de Formato de Checada sin Gafete
  entradaPropuesta?: string;
  salidaPropuesta?: string;
  // Archivo de formato firmado / comprobante adjunto
  archivoFormatoNombre?: string;
  archivoFormatoBase64?: string;
}

export type PayrollReleaseStatus = 'pendiente' | 'en_revision' | 'liberado';

export interface PayrollRelease {
  id: string; // ej: "43_OSCAR_VALENZUELA"
  semanaPeriodo: string; // "YYYY-MM-DD|YYYY-MM-DD"
  semanaNumero: number;
  supervisorNombre: string;
  status: PayrollReleaseStatus;
  liberadoPor?: string;
  fechaLiberacion?: string;
  comentariosSupervisor?: string;
  empleadosCount: number;
  horasNormales: number;
  horasExtras: number;
  alertasCount: number;
  checadasAgregadasSupervisorCount?: number;
  formatosAdjuntosCount?: number;
  faltasConfirmadasCount?: number;
  trabajadaEnSistema?: boolean;
  archivoExcelGenerado?: string;
  // Archivo Excel trabajado devuelto por el supervisor con sus correcciones
  excelTrabajadoNombre?: string;
  excelTrabajadoBase64?: string;
  fechaSubidaExcelTrabajado?: string;
  notasRevision?: string;
  revisadoPor?: string;
  fechaRevision?: string;
}

export interface DispersalEmailDispatch {
  supervisorName: string;
  recipientName: string;
  recipientEmail: string;
  sentAt: string;
  channel: 'sistema_y_correo' | 'sistema';
  subject: string;
}

export interface EmailServerConfig {
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpSecure?: boolean;
  smtpFromName?: string;
  // Enlace y botón de acción hacia el sistema en los correos
  portalUrl?: string;
  textoBotonCorreo?: string;
  // Plantillas personalizables para correo de dispersión inicial
  asuntoDispersion?: string;
  mensajeDispersion?: string;
  // Configuración de alerta automática cuando está por vencer el tiempo límite
  activarAlertaPorVencer?: boolean;
  horasAntesVencimiento?: number; // ej. 2 (enviar alerta cuando falten 2 horas o menos)
  asuntoPorVencer?: string;
  mensajePorVencer?: string;
  updatedAt?: string;
}

export const DEFAULT_EMAIL_TEMPLATES = {
  portalUrl: '',
  textoBotonCorreo: 'Ir al Sistema a Revisar y Liberar Nómina',
  asuntoDispersion: '[CemenQtime] Nómina Semana {semana} Lista para Validación — {supervisor}',
  mensajeDispersion:
    'Hola {nombre},\n\nTu lista de asistencia de la Semana {semana} ({periodo}) ha sido dispersada por {dispersado_por}.\n\nTienes una nómina pendiente por revisar, autorizar tiempos extras o formatos y liberar antes del {fecha_limite} ({horas_limite} horas de plazo).',
  activarAlertaPorVencer: true,
  horasAntesVencimiento: 2,
  asuntoPorVencer: '⚠️ [URGENTE] Tu tiempo para liberar la Nómina Semana {semana} está por finalizar — {supervisor}',
  mensajePorVencer:
    'Hola {nombre},\n\nTe recordamos que tienes la Nómina de la Semana {semana} ({periodo}) pendiente de liberar y el tiempo asignado está a punto de finalizar (restan aprox. {tiempo_restante}).\n\nFecha y hora límite: {fecha_limite}.\nPor favor ingresa de inmediato al portal para concluir la revisión y liberar tu lista.',
};

export function formatEmailTemplate(template: string, vars: Record<string, string>): string {
  let output = template || '';
  Object.entries(vars).forEach(([key, val]) => {
    const regex = new RegExp(`\\{${key}\\}`, 'gi');
    output = output.replace(regex, val ?? '');
  });
  return output;
}

export interface PayrollDispersal {
  id: string; // ej: "disp_semana_43"
  semanaNumero: number;
  semanaPeriodo: string; // "YYYY-MM-DD|YYYY-MM-DD"
  dispersadoPor: string;
  fechaDispersion: string;
  mensaje?: string;
  supervisoresNotificados: string[];
  emailDispatches?: DispersalEmailDispatch[];
  horasLimite?: number;             // ej: 24 (horas para liberar)
  limiteLiberacion?: string;        // ISO string de fecha y hora límite
  recordatoriosVencimientoEnviados?: string[]; // Supervisores a quienes ya se envió la alerta automática por vencer
  cancelada?: boolean;              // Indica si la dispersión fue cancelada globalmente
  fechaCancelacion?: string;        // ISO string
  canceladoPor?: string;            // Nombre de quien canceló
  motivoCancelacion?: string;       // Motivo (ej: "No trabajó su nómina", etc.)
  cerrada?: boolean;                // Indica si la nómina fue cerrada por RH (se conserva en historial pero se oculta a supervisores)
  pendienteDispersar?: boolean;     // Indica que la nómina fue previsualizada/generada por RH pero aún no se dispersa a supervisores
  fechaCierre?: string;             // ISO string de cierre
  cerradaPor?: string;              // Nombre de quien cerró la nómina
  supervisoresCancelados?: string[]; // Si se cancelaron listas específicas
  empleadosCount?: number;          // Total de colaboradores incluidos en la dispersión
  totalHorasNormales?: number;      // Suma de horas normales al momento de dispersar
  totalHorasExtras?: number;        // Suma de horas extras al momento de dispersar
  reportesSnapshot?: any[];         // Respaldo de reportes de la semana dispersada para consulta/edición posterior
}

export interface PortalNotification {
  id: string;
  targetSupervisor?: string;     // Nombre de la lista de supervisor (ej: "OSCAR VALENZUELA")
  targetUserId?: string;         // ID de usuario específico (opcional)
  recipientEmail?: string;       // Correo electrónico empresarial notificado
  semanaNumero: number;
  semanaPeriodo: string;
  titulo: string;
  mensaje: string;
  enviadoPor: string;
  fechaEnvio: string;
  leida: boolean;
  emailEnviado: boolean;
}

export interface PayrollModificationLog {
  id: string;
  timestamp: string;
  employeeId: string;
  employeeName: string;
  supervisorName: string;
  isoDate: string;
  dayName: string;
  actionType:
    | 'checada_agregada'
    | 'formato_permiso'
    | 'falta_confirmada'
    | 'tiempo_extra_autorizado'
    | 'tiempo_extra_rechazado'
    | 'cambio_incidencia'
    | 'nota_supervisor';
  summary: string;
  details?: string;
  modifiedBy: string;
  hasAttachment?: boolean;
  attachmentName?: string;
}

export type LivePresenceStatus = 'working' | 'idle' | 'offline';

export interface LiveActivityLogEntry {
  id: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  action: string;
  tab: string;
  supervisorList?: string;
  timestamp: string;
}

export interface UserLivePresence {
  userId: string;
  userName: string;
  userRole: UserRole;
  email?: string;
  employeeId?: string;
  supervisorList?: string;
  status: LivePresenceStatus;
  activeTab: string;
  currentAction: string;
  lastActionAt: string;
  lastHeartbeatAt: string;
  connectedSince?: string;
  recentActions: LiveActivityLogEntry[];
}

export interface AdminDirectPing {
  id: string;
  targetUserId: string;
  targetUserName: string;
  fromAdminName: string;
  message: string;
  kind: 'saludo' | 'recordatorio' | 'urgente' | 'felicitacion';
  timestamp: string;
}
