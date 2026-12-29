/**
 * Tipos del Centro de Relojes Checadores Biométricos (ZKTeco ADMS / TCP / Agente Local).
 */

export type BiometricConnectionMode = 'adms' | 'tcp_direct' | 'local_agent';

export type BiometricDeviceModel = 'K40' | 'MB360ID' | 'UA860' | 'ZKTeco (Otro)';

export const BIOMETRIC_MODEL_OPTIONS: BiometricDeviceModel[] = [
  'K40',
  'MB360ID',
  'UA860',
  'ZKTeco (Otro)',
];

export const BIOMETRIC_MODE_LABELS: Record<
  BiometricConnectionMode,
  { label: string; short: string; description: string }
> = {
  adms: {
    label: 'ADMS Nube (Tiempo Real)',
    short: 'ADMS Nube',
    description:
      'El reloj envía cada checada automáticamente a tu servidor de Hostinger vía /iclock/cdata.',
  },
  tcp_direct: {
    label: 'TCP Directo (IP Pública)',
    short: 'TCP IP Pública',
    description:
      'Hostinger se conecta directamente al reloj por IP pública y puerto (ej. 4370) para descargar checadas.',
  },
  local_agent: {
    label: 'Agente Red Local (K40 / LAN)',
    short: 'Agente LAN',
    description:
      'Un script ligero en una PC de la red local lee los relojes por IP interna (192.168.x.x) y sube las checadas.',
  },
};

export type BiometricSyncMode = 'manual' | 'realtime';

export const BIOMETRIC_TIMEZONE_OPTIONS: Array<{ offset: number; label: string }> = [
  { offset: -6, label: 'UTC-6 · Centro de México (CDMX, GDL, MTY, Bajío)' },
  { offset: -7, label: 'UTC-7 · Pacífico / Montaña (Chihuahua, Sinaloa, Sonora)' },
  { offset: -8, label: 'UTC-8 · Noroeste (Tijuana, Mexicali, B.C.)' },
  { offset: -5, label: 'UTC-5 · Sureste (Cancún, Quintana Roo)' },
];

export const BIOMETRIC_POLL_DELAY_OPTIONS: Array<{ seconds: number; label: string }> = [
  { seconds: 60, label: '60s (1 min · respuesta rápida)' },
  { seconds: 120, label: '120s (2 min · balanceado)' },
  { seconds: 300, label: '300s (5 min · recomendado, -97% tráfico)' },
  { seconds: 600, label: '600s (10 min · tráfico mínimo)' },
  { seconds: 900, label: '900s (15 min · ultra bajo)' },
  { seconds: 1800, label: '1800s (30 min · ahorro máximo)' },
];

export interface BiometricDevice {
  id: string;
  name: string;
  location: string;
  model: BiometricDeviceModel;
  connectionMode: BiometricConnectionMode;
  /** Modo de descarga ADMS: 'manual' (bajo demanda por admin, por defecto) o 'realtime' (automático) */
  syncMode?: BiometricSyncMode;
  /** Intervalo ADMS Delay en segundos entre consultas /iclock/getrequest (por defecto 300s = 5 min) */
  pollDelaySec?: number;
  /** Zona horaria del checador en horas respecto a UTC (ej. -6 México Centro) */
  timezoneOffset?: number;
  /** Última fecha/hora leída o reportada del reloj (YYYY-MM-DD HH:MM:SS) */
  deviceTime?: string;
  /** ISO de cuándo se verificó o sincronizó la hora del reloj */
  deviceTimeCheckedAt?: string;
  /** Desfase estimado en segundos respecto a la hora esperada de su zona horaria */
  deviceTimeDriftSec?: number;
  /** Número de serie del reloj (clave principal para identificar equipos ADMS) */
  serialNumber?: string;
  /** IP pública (tcp_direct) o IP local (local_agent) */
  ip?: string;
  /** Puerto TCP del reloj (por defecto 4370) */
  port?: number;
  /** Clave de comunicación del reloj (por defecto 0) */
  commKey?: number;
  active: boolean;
  lastSeenAt?: string;
  lastSyncAt?: string;
  lastSyncCount?: number;
  lastError?: string;
  totalPunchesReceived?: number;
  createdAt: string;
  updatedAt: string;
}

export interface BiometricPunchRecord {
  /** Clave única de deduplicación: `${employeeId}|${date}|${time}` */
  id: string;
  /** ID de empleado normalizado a 5 dígitos (ej. "00615") */
  employeeId: string;
  /** Fecha YYYY-MM-DD */
  date: string;
  /** Hora HH:MM (24h) */
  time: string;
  /** Timestamp completo YYYY-MM-DD HH:MM:SS */
  timestamp: string;
  /** Estado reportado por ZKTeco: 0=Entrada, 1=Salida, 2=Salida Descanso, 3=Regreso, 4=TE Entrada, 5=TE Salida */
  punchState: string;
  /** Modo de verificación ZKTeco: 1=Huella, 4=Tarjeta, 15=Rostro, etc. */
  verifyMode?: string;
  deviceSn?: string;
  deviceId?: string;
  deviceName?: string;
  source: BiometricConnectionMode | 'manual';
  addedBy?: string;
  manualReason?: string;
  receivedAt: string;
}

export interface BiometricHubStatusResponse {
  ok: boolean;
  devices: BiometricDevice[];
  agentToken: string;
  totalPunches: number;
  lastPunchAt?: string;
  dateRange?: { minDate: string; maxDate: string } | null;
  recentPunches: BiometricPunchRecord[];
}

// ============================================================================
// BÓVEDA BIOMÉTRICA Y MIGRACIÓN ENTRE CHECADORES (ej. MB360 -> UA860)
// ============================================================================

export type BiometricCloneMode = 'additive' | 'replace';

export interface BiometricUserRecord {
  /** ID de empleado / PIN en el reloj (normalizado a 5 dígitos para cruce, conservando rawPin) */
  pin: string;
  rawPin?: string;
  name: string;
  privilege: number; // 0=Usuario, 14=Admin
  password: string;
  card: string; // Número de tarjeta RFID (vacío o '0' si no tiene)
  group: string;
  tz: string;
  sourceSn: string;
  updatedAt: string;
}

export interface BiometricFingerTemplate {
  /** Clave única `${pin}|${fid}` */
  key: string;
  pin: string;
  rawPin?: string;
  /** Índice de dedo 0..9 */
  fid: number;
  size: number;
  valid: number;
  tmp: string;
  sourceSn: string;
  updatedAt: string;
}

export interface BiometricFaceTemplate {
  /** Clave única `${pin}|${fid}` */
  key: string;
  pin: string;
  rawPin?: string;
  fid: number;
  size: number;
  valid: number;
  tmp: string;
  format: 'face' | 'biodata';
  extraParams?: string;
  sourceSn: string;
  updatedAt: string;
}

export interface BiometricVaultSnapshot {
  usersByPin: Record<string, BiometricUserRecord>;
  fingersByKey: Record<string, BiometricFingerTemplate>;
  facesByKey: Record<string, BiometricFaceTemplate>;
  updatedAt: string;
}

export interface BiometricMigrationJob {
  id: string;
  type: 'backup' | 'clone';
  sourceSn: string;
  targetSn?: string;
  targetName?: string;
  mode?: BiometricCloneMode;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  totalCommands: number;
  sentCommands: number;
  ackCommands: number;
  failedCommands: number;
  selectedUsersCount?: number;
  includeUsers?: boolean;
  includeCards?: boolean;
  includeFingers?: boolean;
  includeFaces?: boolean;
  skippedFacesCount?: number;
  startedAt: string;
  finishedAt?: string;
  lastError?: string;
}

