/**
 * Contexto compartido que server.ts inyecta en cada módulo de rutas independiente.
 */

import type express from 'express';
import type { AuditEventInput } from '../../src/services/serverAudit';
import type { GeofenceConfig } from '../../src/utils/geofence';
import type { SqlPool } from '../db/mysqlPool';

export interface ServerFieldCheckinSession {
  token: string;
  employeeId: string;
  employeeName: string;
  supervisor: string;
  puesto?: string;
  tipo: 'entrada' | 'salida';
  requireLocation?: boolean;
  requirePhoto?: boolean;
  geofence?: GeofenceConfig;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

export interface ServerRouteContext {
  app: express.Express;
  requireAuth: express.RequestHandler;
  requireAdminOrRh: express.RequestHandler;
  readDatabase: () => Record<string, any>;
  writeDatabase: (partial: Record<string, any>) => Record<string, any>;
  broadcastRealtimeEvent: (payload: Record<string, unknown>) => void;
  recordAudit: (input: AuditEventInput) => void;
  ensureDataDir: () => void;
  dataDir: string;
  persistentBackupDir: string;
  biometricHubFile: string;
  persistentBackupBiometricFile: string;
  whatsappBotFile: string;
  persistentBackupWhatsappFile: string;
  fieldCheckinTokens: Map<string, ServerFieldCheckinSession>;
  mysqlPool: SqlPool | null;
  initialBiometricHub?: { devices: any[]; punches: any[]; agentToken: string; updatedAt: string } | null;
  initialBiometricVault?: Record<string, any> | null;
  initialWhatsappConfig?: Record<string, any> | null;
}
