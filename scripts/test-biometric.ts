import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildZkTcpPacket,
  computeZkChecksum,
  convertBiometricPunchesToEventsDB,
  decodeZkTime,
  encodeZkTime,
  generateLocalSyncAgentScript,
  parseAdmsAttlogBody,
  parseZkAttendanceBuffer,
} from '../src/services/zkProtocol.ts';

test('1. ADMS ATTLOG parser: parsea líneas tabuladas ZKTeco, normaliza ID a 5 dígitos y deduplica', () => {
  const sampleAdmsBody = [
    '615\t2026-12-01 07:58:14\t0\t1\t0\t0',
    '615\t2026-12-01 07:58:14\t0\t1\t0\t0', // duplicado exacto
    '615\t2026-12-01 17:04:33\t1\t15\t0\t0',
    '00042\t2026-12-01 08:01:05\t0\t4\t0\t0',
    'OPLOG 3\t0\t2026-12-01 09:00:00\t0\t0\t0\t0', // debe ignorarse
    '',
  ].join('\n');

  const punches = parseAdmsAttlogBody(sampleAdmsBody, {
    deviceSn: 'CN987654321',
    deviceId: 'zk_adms_CN987654321',
    deviceName: 'MB360ID Caseta',
  });

  assert.equal(punches.length, 3);
  assert.equal(punches[0].employeeId, '00615');
  assert.equal(punches[0].date, '2026-12-01');
  assert.equal(punches[0].time, '07:58');
  assert.equal(punches[0].punchState, '0');
  assert.equal(punches[0].source, 'adms');

  assert.equal(punches[1].employeeId, '00615');
  assert.equal(punches[1].time, '17:04');
  assert.equal(punches[1].punchState, '1');
  assert.equal(punches[1].verifyMode, '15');

  assert.equal(punches[2].employeeId, '00042');
  assert.equal(punches[2].time, '08:01');
});

test('2. Protocolo binario TCP ZKTeco: framing, checksum y decodificación de registros de 40 bytes (K40/MB360ID/UA860)', () => {
  const encoded = encodeZkTime(2026, 12, 2, 8, 15, 30);
  const decoded = decodeZkTime(encoded);
  assert.deepEqual(decoded, {
    date: '2026-12-02',
    time: '08:15',
    timestamp: '2026-12-02 08:15:30',
  });

  const pkt = buildZkTcpPacket(1000, 0, 0);
  assert.equal(pkt.length, 16);
  assert.deepEqual(pkt.subarray(0, 4), Buffer.from([0x50, 0x50, 0x82, 0x7d]));
  assert.equal(pkt.readUInt32LE(4), 8);
  const zkPart = pkt.subarray(8);
  assert.equal(zkPart.readUInt16LE(2), computeZkChecksum(zkPart));

  // Construir buffer binario con 4 bytes de tamaño + 2 registros de 40 bytes
  const header = Buffer.alloc(4);
  header.writeUInt32LE(80, 0);

  const rec1 = Buffer.alloc(40);
  rec1.writeUInt16LE(1, 0);
  rec1.write('1025', 2, 'ascii');
  rec1[26] = 1; // huella
  rec1.writeUInt32LE(encodeZkTime(2026, 12, 2, 6, 55, 0), 27);
  rec1[31] = 0; // entrada

  const rec2 = Buffer.alloc(40);
  rec2.writeUInt16LE(1, 0);
  rec2.write('1025', 2, 'ascii');
  rec2[26] = 1;
  rec2.writeUInt32LE(encodeZkTime(2026, 12, 2, 16, 10, 0), 27);
  rec2[31] = 1; // salida

  const rawBuf = Buffer.concat([header, rec1, rec2]);
  const parsed = parseZkAttendanceBuffer(rawBuf, {
    deviceId: 'zk_k40_1',
    deviceName: 'K40 Planta',
    source: 'tcp_direct',
  });

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].employeeId, '01025');
  assert.equal(parsed[0].date, '2026-12-02');
  assert.equal(parsed[0].time, '06:55');
  assert.equal(parsed[0].punchState, '0');
  assert.equal(parsed[1].time, '16:10');
  assert.equal(parsed[1].punchState, '1');
});

test('3. Conversión a EventsDB (DayEventStore) con filtro de semana y generación de Agente LAN', () => {
  const punches = parseAdmsAttlogBody(
    [
      '615\t2026-11-30 17:02:00\t1\t1',
      '615\t2026-11-30 07:55:00\t0\t1',
      '615\t2026-11-20 08:00:00\t0\t1', // fuera de rango
    ].join('\n'),
    { deviceName: 'UA860' }
  );

  const { eventsDB, matchedCount, employeesCount } = convertBiometricPunchesToEventsDB(punches, {
    startDate: '2026-11-30',
    endDate: '2026-12-06',
  });

  assert.equal(matchedCount, 2);
  assert.equal(employeesCount, 1);
  const dayStore = eventsDB['00615']['2026-11-30'];
  assert.ok(dayStore);
  assert.deepEqual(dayStore.todas, ['07:55', '17:02']);
  assert.equal(dayStore.registrosCrudos[0].codigo, 'ENT');
  assert.equal(dayStore.registrosCrudos[1].codigo, 'SNT');
  assert.equal(eventsDB['00615']['2026-11-20'], undefined);

  const script = generateLocalSyncAgentScript({
    serverUrl: 'https://nomina.cemenquin.com',
    agentToken: 'tok_test_1234567890',
    devices: [{ id: 'd1', name: 'K40 Almacén', ip: '192.168.1.201', port: 4370, commKey: 0 }],
  });
  assert.equal(script.includes('https://nomina.cemenquin.com'), true);
  assert.equal(script.includes('tok_test_1234567890'), true);
  assert.equal(script.includes('192.168.1.201'), true);
});

test('mergeEventsDBWithDbPriority da prioridad absoluta a BD sobre Excel por empleado', async () => {
  const { mergeEventsDBWithDbPriority } = await import('../src/parsers/biometricParser');
  const dbPunches = parseAdmsAttlogBody(
    ['615\t2026-11-30 08:01:00\t0\t1', '615\t2026-11-30 17:05:00\t1\t1'].join('\n'),
    { deviceName: 'UA860' }
  );
  const excelPunches = parseAdmsAttlogBody(
    [
      '615\t2026-11-30 09:30:00\t0\t1', // Debe IGNORARSE porque 00615 ya existe en BD
      '700\t2026-11-30 07:50:00\t0\t1', // Debe TOMARSE porque 00700 NO tiene checadas en BD
    ].join('\n'),
    { deviceName: 'Excel' }
  );

  const dbEvents = convertBiometricPunchesToEventsDB(dbPunches).eventsDB;
  const excelEvents = convertBiometricPunchesToEventsDB(excelPunches).eventsDB;

  const res = mergeEventsDBWithDbPriority(dbEvents, excelEvents, '2026-11-30', '2026-12-06');
  assert.deepEqual(res.dbEmployeeIds, ['00615']);
  assert.deepEqual(res.excelFallbackEmployeeIds, ['00700']);
  assert.deepEqual(res.ignoredExcelEmployeeIds, ['00615']);
  assert.deepEqual(res.merged['00615']['2026-11-30'].todas, ['08:01', '17:05']);
  assert.deepEqual(res.merged['00700']['2026-11-30'].todas, ['07:50']);
});

test('zkBiometricVault: parsea OPERLOG (USER+Card, FP, FACE/BIODATA), construye comandos ADMS y valida compatibilidad UA860', async () => {
  const {
    parseAdmsOperlogPayload,
    buildAdmsUserUpdateCommand,
    buildAdmsFingerUpdateCommand,
    modelSupportsFace,
    parseAdmsDeviceCmdAck,
  } = await import('../src/services/zkBiometricVault');

  const sampleOperlog = [
    'USER PIN=615\tName=OSCAR SULIVAN\tPri=0\tPasswd=1234\tCard=98765432\tGrp=1\tTZ=0000000100000000',
    'FP PIN=615\tFID=0\tSize=512\tValid=1\tTMP=QWERTYBASE64HUELLA==',
    'FACE PIN=615\tFID=0\tSize=1024\tValid=1\tTMP=FACEBASE64==',
  ].join('\n');

  const parsed = parseAdmsOperlogPayload(sampleOperlog, 'MB360SN01');
  assert.equal(parsed.users.length, 1);
  assert.equal(parsed.users[0].pin, '00615');
  assert.equal(parsed.users[0].card, '98765432');
  assert.equal(parsed.fingers.length, 1);
  assert.equal(parsed.fingers[0].key, '00615|0');
  assert.equal(parsed.faces.length, 1);

  const cmdWithCard = buildAdmsUserUpdateCommand(parsed.users[0], { includeCard: true });
  const cmdNoCard = buildAdmsUserUpdateCommand(parsed.users[0], { includeCard: false });
  assert.equal(cmdWithCard.includes('Card=98765432'), true);
  assert.equal(cmdNoCard.includes('Card=\t'), true);

  const fpCmd = buildAdmsFingerUpdateCommand(parsed.fingers[0]);
  assert.equal(fpCmd.startsWith('DATA UPDATE FINGERTMP PIN=615\tFID=0\t'), true);

  assert.equal(modelSupportsFace('MB360ID'), true);
  assert.equal(modelSupportsFace('UA860'), false);
  assert.equal(modelSupportsFace('K40'), false);

  const acks = parseAdmsDeviceCmdAck('ID=101&Return=0&CMD=DATA\nID=102&Return=-1&CMD=DATA\n');
  assert.equal(acks.length, 2);
  assert.equal(acks[0].id, 101);
  assert.equal(acks[0].returnCode, 0);
  assert.equal(acks[1].returnCode, -1);
});

test('parseUsbAttlogDat: parsea archivo USB *_attlog.dat con espacios iniciales, 6 columnas y deduplicación', async () => {
  const { parseUsbAttlogDat } = await import('../src/services/zkProtocol');
  const sampleUsb = [
    '      747\t2026-12-01 00:00:04\t16\t0\t1\t0',
    '      747\t2026-12-01 00:00:07\t16\t0\t1\t0', // mismo minuto → deduplicado
    '      907\t2026-12-01 00:00:12\t16\t0\t1\t0',
    '     1067\t2026-12-01 00:00:15\t16\t0\t2\t0',
    '     1108\t2026-12-01 00:00:20\t16\t0\t1\t0',
    '      843\t2026-12-01 00:00:26\t16\t0\t1\t0',
  ].join('\n');

  const punches = parseUsbAttlogDat(sampleUsb, { fileName: '16_attlog.dat' });
  assert.equal(punches.length, 5);
  assert.equal(punches[0].employeeId, '00747');
  assert.equal(punches[0].date, '2026-12-01');
  assert.equal(punches[0].time, '00:00');
  assert.equal(punches[0].punchState, '0');
  assert.equal(punches[0].verifyMode, '1');
  assert.equal(punches[0].deviceName, 'USB Checador #16');
  assert.equal(punches[2].employeeId, '01067');
  assert.equal(punches[2].verifyMode, '2');
});



