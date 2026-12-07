/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { GeofenceConfig } from '../utils/geofence';

export type FieldCheckinType = 'entrada' | 'salida';

export interface FieldCheckinSession {
  token: string;
  employeeId: string;
  employeeName: string;
  supervisor: string;
  puesto?: string;
  tipo: FieldCheckinType;
  requireLocation?: boolean;
  requirePhoto?: boolean;
  geofence?: GeofenceConfig;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

export interface FieldCheckinRecord {
  id: string;
  token?: string;
  employeeId: string;
  employeeName: string;
  supervisor: string;
  puesto?: string;
  tipo: FieldCheckinType;
  timestamp: string;
  isoDate: string; // YYYY-MM-DD
  hora: string;    // HH:MM
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  puntoVenta: string;
  geofenceName?: string;
  geofenceDistanceMeters?: number | null;
  notas?: string;
  photoBase64?: string;
  source: 'whatsapp_mobile' | 'whatsapp_simulator';
  injectedToPayroll?: boolean;
}
