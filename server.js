// server.ts
import express from "express";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import zlib from "zlib";
import nodemailer from "nodemailer";
import { createServer as createViteServer } from "vite";

// src/services/zkProtocol.ts
import net from "node:net";
var CMD_CONNECT = 1e3;
var CMD_EXIT = 1001;
var CMD_ENABLEDEVICE = 1002;
var CMD_DISABLEDEVICE = 1003;
var CMD_AUTH = 1102;
var CMD_ATTLOG_RRQ = 13;
var CMD_PREPARE_DATA = 1500;
var CMD_DATA = 1501;
var CMD_FREE_DATA = 1502;
var CMD_ACK_OK = 2e3;
var CMD_ACK_UNAUTH = 2005;
var TCP_MAGIC = Buffer.from([80, 80, 130, 125]);
function normalizeBiometricEmpId(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) {
    return s.padStart(5, "0");
  }
  return s.toUpperCase();
}
function makeBiometricPunchId(employeeId, date, time) {
  return `${employeeId}|${date}|${time}`;
}
function computeZkChecksum(buf) {
  let chksum = 0;
  let i = 0;
  const len = buf.length;
  while (i + 1 < len) {
    if (i !== 2) {
      chksum += buf.readUInt16LE(i);
    }
    i += 2;
  }
  if (len % 2 === 1) {
    chksum += buf[len - 1];
  }
  while (chksum > 65535) {
    chksum = (chksum & 65535) + (chksum >> 16);
  }
  return ~chksum & 65535;
}
function buildZkTcpPacket(command, sessionId, replyId, data = Buffer.alloc(0)) {
  const zkPayload = Buffer.alloc(8 + data.length);
  zkPayload.writeUInt16LE(command, 0);
  zkPayload.writeUInt16LE(0, 2);
  zkPayload.writeUInt16LE(sessionId & 65535, 4);
  zkPayload.writeUInt16LE(replyId & 65535, 6);
  if (data.length > 0) {
    data.copy(zkPayload, 8);
  }
  const checksum = computeZkChecksum(zkPayload);
  zkPayload.writeUInt16LE(checksum, 2);
  const tcpHeader = Buffer.alloc(8);
  TCP_MAGIC.copy(tcpHeader, 0);
  tcpHeader.writeUInt32LE(zkPayload.length, 4);
  return Buffer.concat([tcpHeader, zkPayload]);
}
function makeZkCommKey(key, sessionId, ticks = 50) {
  let k = 0;
  for (let i = 0; i < 32; i++) {
    if (key & 1 << i) {
      k = (k << 1 | 1) >>> 0;
    } else {
      k = k << 1 >>> 0;
    }
  }
  k = k + sessionId >>> 0;
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(k, 0);
  buf[0] ^= 90;
  buf[1] ^= 75;
  buf[2] ^= 83;
  buf[3] ^= 79;
  const h0 = buf.readUInt16LE(0);
  const h1 = buf.readUInt16LE(2);
  buf.writeUInt16LE(h1, 0);
  buf.writeUInt16LE(h0, 2);
  const B = ticks & 255;
  buf[0] ^= B;
  buf[1] ^= B;
  buf[2] = B;
  buf[3] ^= B;
  return buf;
}
function decodeZkTime(t) {
  if (!Number.isFinite(t) || t <= 0) return null;
  let v = t >>> 0;
  const second = v % 60;
  v = Math.floor(v / 60);
  const minute = v % 60;
  v = Math.floor(v / 60);
  const hour = v % 24;
  v = Math.floor(v / 24);
  const day = v % 31 + 1;
  v = Math.floor(v / 31);
  const month = v % 12 + 1;
  v = Math.floor(v / 12);
  const year = v + 2e3;
  if (year < 2e3 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${year}-${pad(month)}-${pad(day)}`;
  const time = `${pad(hour)}:${pad(minute)}`;
  const timestamp = `${date} ${time}:${pad(second)}`;
  return { date, time, timestamp };
}
function parseZkAttendanceBuffer(rawBuffer, meta) {
  if (!rawBuffer || rawBuffer.length < 12) return [];
  const data = rawBuffer.subarray(4);
  const results = [];
  const seen = /* @__PURE__ */ new Set();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  if (data.length >= 40 && data.length % 40 === 0) {
    for (let offset = 0; offset + 40 <= data.length; offset += 40) {
      const uid = data.readUInt16LE(offset);
      const userIdRaw = data.subarray(offset + 2, offset + 26).toString("ascii").replace(/\0.*$/g, "").trim();
      const verifyMode = String(data[offset + 26] ?? 1);
      const encodedTime = data.readUInt32LE(offset + 27);
      const punchState = String(data[offset + 31] ?? 0);
      const empId = normalizeBiometricEmpId(userIdRaw || String(uid));
      const dt = decodeZkTime(encodedTime);
      if (!empId || !dt) continue;
      const id = makeBiometricPunchId(empId, dt.date, dt.time);
      if (seen.has(id)) continue;
      seen.add(id);
      results.push({
        id,
        employeeId: empId,
        date: dt.date,
        time: dt.time,
        timestamp: dt.timestamp,
        punchState,
        verifyMode,
        deviceId: meta.deviceId,
        deviceName: meta.deviceName,
        deviceSn: meta.deviceSn,
        source: meta.source,
        receivedAt: nowIso
      });
    }
    return results;
  }
  const recordSize = data.length % 16 === 0 ? 16 : data.length % 8 === 0 ? 8 : 0;
  if (recordSize > 0) {
    for (let offset = 0; offset + recordSize <= data.length; offset += recordSize) {
      const uid = data.readUInt16LE(offset);
      const encodedTime = recordSize === 16 ? data.readUInt32LE(offset + 8) : data.readUInt32LE(offset + 4);
      const empId = normalizeBiometricEmpId(String(uid));
      const dt = decodeZkTime(encodedTime);
      if (!empId || !dt) continue;
      const id = makeBiometricPunchId(empId, dt.date, dt.time);
      if (seen.has(id)) continue;
      seen.add(id);
      results.push({
        id,
        employeeId: empId,
        date: dt.date,
        time: dt.time,
        timestamp: dt.timestamp,
        punchState: "0",
        deviceId: meta.deviceId,
        deviceName: meta.deviceName,
        deviceSn: meta.deviceSn,
        source: meta.source,
        receivedAt: nowIso
      });
    }
  }
  return results;
}
function parseAdmsAttlogBody(bodyText, meta) {
  if (!bodyText || typeof bodyText !== "string") return [];
  const lines = bodyText.split(/\r?\n/);
  const results = [];
  const seen = /* @__PURE__ */ new Set();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("OPLOG") || line.startsWith("USER")) continue;
    const parts = line.includes("	") ? line.split("	") : line.split(/\s+/);
    if (parts.length < 2) continue;
    const empId = normalizeBiometricEmpId(parts[0]);
    if (!empId) continue;
    let datePart = "";
    let timePart = "";
    let secPart = "00";
    let nextIdx = 2;
    const combinedMatch = parts[1].match(
      /^(\d{4}-\d{2}-\d{2})[\sT](\d{2}):(\d{2})(?::(\d{2}))?/
    );
    if (combinedMatch) {
      datePart = combinedMatch[1];
      timePart = `${combinedMatch[2]}:${combinedMatch[3]}`;
      secPart = combinedMatch[4] || "00";
      nextIdx = 2;
    } else if (parts.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(parts[1]) && /^\d{2}:\d{2}/.test(parts[2])) {
      datePart = parts[1];
      const tm = parts[2].match(/^(\d{2}):(\d{2})(?::(\d{2}))?/);
      if (tm) {
        timePart = `${tm[1]}:${tm[2]}`;
        secPart = tm[3] || "00";
      }
      nextIdx = 3;
    }
    if (!datePart || !timePart) continue;
    const punchState = (parts[nextIdx] ?? "0").trim() || "0";
    const verifyMode = (parts[nextIdx + 1] ?? "").trim() || void 0;
    const id = makeBiometricPunchId(empId, datePart, timePart);
    if (seen.has(id)) continue;
    seen.add(id);
    results.push({
      id,
      employeeId: empId,
      date: datePart,
      time: timePart,
      timestamp: `${datePart} ${timePart}:${secPart}`,
      punchState,
      verifyMode,
      deviceSn: meta.deviceSn,
      deviceId: meta.deviceId,
      deviceName: meta.deviceName,
      source: "adms",
      receivedAt: nowIso
    });
  }
  return results;
}
function convertBiometricPunchesToEventsDB(punches, options) {
  const eventsDB = {};
  let matchedCount = 0;
  const startDate = options?.startDate?.trim() || "";
  const endDate = options?.endDate?.trim() || "";
  for (const p of punches) {
    if (!p.employeeId || !p.date || !p.time) continue;
    if (startDate && p.date < startDate) continue;
    if (endDate && p.date > endDate) continue;
    if (!eventsDB[p.employeeId]) {
      eventsDB[p.employeeId] = {};
    }
    if (!eventsDB[p.employeeId][p.date]) {
      eventsDB[p.employeeId][p.date] = {
        entradas: {},
        salidas: {},
        rstHoras: [],
        registrosCrudos: [],
        isRST: false,
        ret: false,
        todas: []
      };
    }
    const dayStore = eventsDB[p.employeeId][p.date];
    if (dayStore.registrosCrudos.some((item2) => item2.hora === p.time)) continue;
    const isExit = p.punchState === "1" || p.punchState === "5";
    const codigo = isExit ? "SNT" : "ENT";
    const item = {
      hora: p.time,
      codigo,
      descripcion: p.deviceName ? `ZKTeco \xB7 ${p.deviceName}` : "ZKTeco Directo"
    };
    dayStore.registrosCrudos.push(item);
    if (isExit) {
      dayStore.salidas[codigo] = [...dayStore.salidas[codigo] || [], p.time];
    } else {
      dayStore.entradas[codigo] = [...dayStore.entradas[codigo] || [], p.time];
    }
    dayStore.todas.push(p.time);
    matchedCount += 1;
  }
  Object.values(eventsDB).forEach((byDate) => {
    Object.values(byDate).forEach((dayStore) => {
      dayStore.registrosCrudos.sort((a, b) => a.hora.localeCompare(b.hora));
      dayStore.todas = Array.from(new Set(dayStore.todas)).sort((a, b) => a.localeCompare(b));
    });
  });
  return {
    eventsDB,
    matchedCount,
    employeesCount: Object.keys(eventsDB).length
  };
}
var ZkTcpSession = class {
  constructor(host, port, timeoutMs = 1e4) {
    this.host = host;
    this.port = port;
    this.rxBuffer = Buffer.alloc(0);
    this.sessionId = 0;
    this.replyId = 65535;
    this.waiters = [];
    this.rejecters = [];
    this.timeoutMs = timeoutMs;
    this.socket = new net.Socket();
  }
  connect() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.socket.destroy();
        reject(new Error(`Tiempo de espera agotado conectando a ${this.host}:${this.port}`));
      }, this.timeoutMs);
      this.socket.once("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`Error de red hacia ${this.host}:${this.port} \u2014 ${err.message}`));
      });
      this.socket.connect(this.port, this.host, () => {
        clearTimeout(timer);
        this.socket.on("data", (chunk) => this.onData(chunk));
        this.socket.on("error", (err) => this.failAll(err));
        this.socket.on("close", () => this.failAll(new Error("Conexi\xF3n cerrada por el checador")));
        resolve();
      });
    });
  }
  failAll(err) {
    while (this.rejecters.length > 0) {
      const rej = this.rejecters.shift();
      this.waiters.shift();
      rej?.(err);
    }
  }
  onData(chunk) {
    this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
    while (this.rxBuffer.length >= 16) {
      const magicIdx = this.rxBuffer.indexOf(TCP_MAGIC);
      if (magicIdx === -1) {
        this.rxBuffer = Buffer.alloc(0);
        return;
      }
      if (magicIdx > 0) {
        this.rxBuffer = this.rxBuffer.subarray(magicIdx);
      }
      if (this.rxBuffer.length < 8) return;
      const zkLen = this.rxBuffer.readUInt32LE(4);
      if (this.rxBuffer.length < 8 + zkLen) return;
      const zkBuf = this.rxBuffer.subarray(8, 8 + zkLen);
      this.rxBuffer = this.rxBuffer.subarray(8 + zkLen);
      if (zkBuf.length >= 8) {
        const parsed = {
          command: zkBuf.readUInt16LE(0),
          checksum: zkBuf.readUInt16LE(2),
          sessionId: zkBuf.readUInt16LE(4),
          replyId: zkBuf.readUInt16LE(6),
          payload: zkBuf.subarray(8)
        };
        const waiter = this.waiters.shift();
        this.rejecters.shift();
        waiter?.(parsed);
      }
    }
  }
  nextPacket() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(wrappedResolve);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
          this.rejecters.splice(idx, 1);
        }
        reject(new Error(`Sin respuesta del checador ${this.host}:${this.port} (${this.timeoutMs}ms)`));
      }, this.timeoutMs);
      const wrappedResolve = (pkt) => {
        clearTimeout(timer);
        resolve(pkt);
      };
      const wrappedReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
      this.waiters.push(wrappedResolve);
      this.rejecters.push(wrappedReject);
    });
  }
  async sendCommand(command, data = Buffer.alloc(0)) {
    this.replyId = this.replyId + 1 & 65535;
    const pkt = buildZkTcpPacket(command, this.sessionId, this.replyId, data);
    const replyPromise = this.nextPacket();
    this.socket.write(pkt);
    const reply = await replyPromise;
    if (command === CMD_CONNECT) {
      this.sessionId = reply.sessionId;
    }
    return reply;
  }
  async receiveChunkedData(expectedTotalBytes) {
    const chunks = [];
    let collected = 0;
    while (collected < expectedTotalBytes) {
      const pkt = await this.nextPacket();
      if (pkt.command === CMD_DATA) {
        chunks.push(pkt.payload);
        collected += pkt.payload.length;
      } else if (pkt.command === CMD_ACK_OK) {
        break;
      } else {
        break;
      }
    }
    return Buffer.concat(chunks);
  }
  close() {
    try {
      this.socket.destroy();
    } catch {
    }
  }
};
async function testZKTecoTcpConnection(params) {
  const started = Date.now();
  const port = params.port || 4370;
  const session = new ZkTcpSession(params.ip, port, params.timeoutMs || 8e3);
  try {
    await session.connect();
    const res = await session.sendCommand(CMD_CONNECT);
    if (res.command === CMD_ACK_UNAUTH) {
      const authPayload = makeZkCommKey(params.commKey || 0, res.sessionId);
      const authRes = await session.sendCommand(CMD_AUTH, authPayload);
      if (authRes.command !== CMD_ACK_OK) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          message: "El checador rechaz\xF3 la clave de comunicaci\xF3n (CommKey)."
        };
      }
    } else if (res.command !== CMD_ACK_OK) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: `Respuesta inesperada del checador (c\xF3digo ${res.command}).`
      };
    }
    await session.sendCommand(CMD_EXIT).catch(() => {
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: `Conexi\xF3n exitosa con ${params.ip}:${port} (${Date.now() - started} ms).`
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: err instanceof Error ? err.message : "No se pudo conectar al checador."
    };
  } finally {
    session.close();
  }
}
async function fetchZKTecoAttendanceLogs(params) {
  const port = params.port || 4370;
  const session = new ZkTcpSession(params.ip, port, params.timeoutMs || 12e3);
  try {
    await session.connect();
    const conn = await session.sendCommand(CMD_CONNECT);
    if (conn.command === CMD_ACK_UNAUTH) {
      const authPayload = makeZkCommKey(params.commKey || 0, conn.sessionId);
      const authRes = await session.sendCommand(CMD_AUTH, authPayload);
      if (authRes.command !== CMD_ACK_OK) {
        throw new Error("Clave de comunicaci\xF3n (CommKey) inv\xE1lida en el checador.");
      }
    } else if (conn.command !== CMD_ACK_OK) {
      throw new Error(`No se pudo abrir sesi\xF3n ZKTeco (c\xF3digo ${conn.command}).`);
    }
    await session.sendCommand(CMD_DISABLEDEVICE).catch(() => {
    });
    let rawData = Buffer.alloc(0);
    const attRes = await session.sendCommand(CMD_ATTLOG_RRQ);
    if (attRes.command === CMD_DATA) {
      rawData = attRes.payload;
    } else if (attRes.command === CMD_PREPARE_DATA && attRes.payload.length >= 4) {
      const expectedBytes = attRes.payload.readUInt32LE(0);
      rawData = await session.receiveChunkedData(expectedBytes);
      await session.sendCommand(CMD_FREE_DATA).catch(() => {
      });
    }
    await session.sendCommand(CMD_ENABLEDEVICE).catch(() => {
    });
    await session.sendCommand(CMD_EXIT).catch(() => {
    });
    return parseZkAttendanceBuffer(rawData, {
      deviceId: params.deviceId,
      deviceName: params.deviceName,
      deviceSn: params.deviceSn,
      source: params.source || "tcp_direct"
    });
  } finally {
    session.close();
  }
}
function generateLocalSyncAgentScript(config) {
  const cleanUrl = config.serverUrl.replace(/\/+$/, "");
  const intervalMin = config.intervalMinutes || 10;
  const fallbackDevicesJson = JSON.stringify(config.devices, null, 2);
  return `#!/usr/bin/env node
/**
 * CemenQtime Sync Agent v2 \u2014 Puente autom\xE1tico multi-reloj para ZKTeco en red local (K40 / MB360ID / UA860)
 * - Consulta autom\xE1ticamente en CemenQtime TODOS los relojes "Agente Red Local" activos en cada ciclo.
 * - Ya NO necesitas volver a descargar ni editar este archivo cuando agregues o cambies checadores en el sistema.
 * Requisitos: Node.js 18+ (sin instalar paquetes externos).
 * Uso: node cemenqtime-zk-agent.mjs
 */

import net from 'node:net';

const SERVER_URL = ${JSON.stringify(cleanUrl)};
const AGENT_TOKEN = ${JSON.stringify(config.agentToken)};
const INTERVAL_MINUTES = ${intervalMin};
const FALLBACK_DEVICES = ${fallbackDevicesJson};

const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ENABLEDEVICE = 1002;
const CMD_DISABLEDEVICE = 1003;
const CMD_AUTH = 1102;
const CMD_ATTLOG_RRQ = 13;
const CMD_PREPARE_DATA = 1500;
const CMD_DATA = 1501;
const CMD_FREE_DATA = 1502;
const CMD_ACK_OK = 2000;
const CMD_ACK_UNAUTH = 2005;
const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d]);

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function computeChecksum(buf) {
  let c = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    if (i !== 2) c += buf.readUInt16LE(i);
  }
  if (buf.length % 2 === 1) c += buf[buf.length - 1];
  while (c > 0xffff) c = (c & 0xffff) + (c >> 16);
  return ~c & 0xffff;
}

function buildPacket(cmd, sessionId, replyId, data = Buffer.alloc(0)) {
  const zk = Buffer.alloc(8 + data.length);
  zk.writeUInt16LE(cmd, 0);
  zk.writeUInt16LE(0, 2);
  zk.writeUInt16LE(sessionId & 0xffff, 4);
  zk.writeUInt16LE(replyId & 0xffff, 6);
  if (data.length) data.copy(zk, 8);
  zk.writeUInt16LE(computeChecksum(zk), 2);
  const hdr = Buffer.alloc(8);
  TCP_MAGIC.copy(hdr, 0);
  hdr.writeUInt32LE(zk.length, 4);
  return Buffer.concat([hdr, zk]);
}

function makeCommKey(key, sessionId, ticks = 50) {
  let k = 0;
  for (let i = 0; i < 32; i++) k = key & (1 << i) ? ((k << 1) | 1) >>> 0 : (k << 1) >>> 0;
  k = (k + sessionId) >>> 0;
  const b = Buffer.alloc(4);
  b.writeUInt32LE(k, 0);
  b[0] ^= 0x5a; b[1] ^= 0x4b; b[2] ^= 0x53; b[3] ^= 0x4f;
  const h0 = b.readUInt16LE(0), h1 = b.readUInt16LE(2);
  b.writeUInt16LE(h1, 0); b.writeUInt16LE(h0, 2);
  const B = ticks & 0xff;
  b[0] ^= B; b[1] ^= B; b[2] = B; b[3] ^= B;
  return b;
}

function decodeZkTime(t) {
  let v = t >>> 0;
  const sec = v % 60; v = Math.floor(v / 60);
  const min = v % 60; v = Math.floor(v / 60);
  const hr = v % 24; v = Math.floor(v / 24);
  const day = (v % 31) + 1; v = Math.floor(v / 31);
  const mon = (v % 12) + 1; v = Math.floor(v / 12);
  const yr = v + 2000;
  if (yr < 2000 || yr > 2099) return null;
  const p = n => String(n).padStart(2, '0');
  return { date: \`\${yr}-\${p(mon)}-\${p(day)}\`, time: \`\${p(hr)}:\${p(min)}\`, timestamp: \`\${yr}-\${p(mon)}-\${p(day)} \${p(hr)}:\${p(min)}:\${p(sec)}\` };
}

function readLogsFromDevice(dev) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let rx = Buffer.alloc(0);
    let sessionId = 0;
    let replyId = 0xffff;
    let settled = false;
    const waiters = [];

    const finishError = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      while (waiters.length > 0) {
        const w = waiters.shift();
        w?.rej(err);
      }
      try { socket.destroy(); } catch {}
      reject(err);
    };

    const finishOk = punches => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve(punches);
    };

    const timer = setTimeout(() => {
      finishError(new Error('Tiempo agotado (15s) conectando a ' + dev.ip + ':' + (dev.port || 4370)));
    }, 15000);

    const nextPkt = () => new Promise((res, rej) => {
      if (settled) return rej(new Error('Socket cerrado'));
      waiters.push({ res, rej });
    });

    const sendCmd = async (cmd, data = Buffer.alloc(0)) => {
      replyId = (replyId + 1) & 0xffff;
      const p = nextPkt();
      socket.write(buildPacket(cmd, sessionId, replyId, data));
      const r = await p;
      if (cmd === CMD_CONNECT) sessionId = r.sessionId;
      return r;
    };

    socket.on('data', chunk => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 16) {
        const idx = rx.indexOf(TCP_MAGIC);
        if (idx === -1) { rx = Buffer.alloc(0); return; }
        if (idx > 0) rx = rx.subarray(idx);
        const len = rx.readUInt32LE(4);
        if (rx.length < 8 + len) return;
        const zk = rx.subarray(8, 8 + len);
        rx = rx.subarray(8 + len);
        const w = waiters.shift();
        w?.res({ command: zk.readUInt16LE(0), sessionId: zk.readUInt16LE(4), payload: zk.subarray(8) });
      }
    });

    socket.on('error', err => finishError(new Error('Error TCP hacia ' + dev.ip + ': ' + err.message)));
    socket.on('close', () => {
      if (!settled) finishError(new Error('El reloj ' + dev.ip + ' cerr\xF3 la conexi\xF3n inesperadamente'));
    });

    socket.connect(dev.port || 4370, dev.ip, async () => {
      try {
        const conn = await sendCmd(CMD_CONNECT);
        if (conn.command === CMD_ACK_UNAUTH) {
          const auth = await sendCmd(CMD_AUTH, makeCommKey(dev.commKey || 0, conn.sessionId));
          if (auth.command !== CMD_ACK_OK) throw new Error('CommKey inv\xE1lida');
        }
        await sendCmd(CMD_DISABLEDEVICE).catch(() => {});
        const att = await sendCmd(CMD_ATTLOG_RRQ);
        let raw = Buffer.alloc(0);
        if (att.command === CMD_DATA) raw = att.payload;
        else if (att.command === CMD_PREPARE_DATA && att.payload.length >= 4) {
          const total = att.payload.readUInt32LE(0);
          const chunks = [];
          let got = 0;
          while (got < total) {
            const p = await nextPkt();
            if (p.command !== CMD_DATA) break;
            chunks.push(p.payload);
            got += p.payload.length;
          }
          raw = Buffer.concat(chunks);
          await sendCmd(CMD_FREE_DATA).catch(() => {});
        }
        await sendCmd(CMD_ENABLEDEVICE).catch(() => {});
        await sendCmd(CMD_EXIT).catch(() => {});

        const data = raw.length >= 4 ? raw.subarray(4) : Buffer.alloc(0);
        const punches = [];
        if (data.length >= 40 && data.length % 40 === 0) {
          for (let o = 0; o + 40 <= data.length; o += 40) {
            const uid = data.readUInt16LE(o);
            const pin = data.subarray(o + 2, o + 26).toString('ascii').replace(/\\0.*$/g, '').trim() || String(uid);
            const empId = /^\\d+$/.test(pin) ? pin.padStart(5, '0') : pin.toUpperCase();
            const dt = decodeZkTime(data.readUInt32LE(o + 27));
            if (!dt) continue;
            punches.push({
              employeeId: empId,
              date: dt.date,
              time: dt.time,
              timestamp: dt.timestamp,
              punchState: String(data[o + 31] ?? 0),
              verifyMode: String(data[o + 26] ?? 1),
            });
          }
        }
        finishOk(punches);
      } catch (err) {
        finishError(err);
      }
    });
  });
}

async function fetchActiveLanDevices() {
  try {
    const res = await fetch(\`\${SERVER_URL}/api/biometric/agent-devices\`, {
      headers: { 'x-agent-token': AGENT_TOKEN },
    });
    if (res.ok) {
      const json = await res.json();
      if (json.ok && Array.isArray(json.devices)) {
        return json.devices;
      }
    }
  } catch (err) {
    console.warn(\`  ! No se pudo refrescar la lista desde CemenQtime (\${err.message}); usando lista local de respaldo.\`);
  }
  return FALLBACK_DEVICES;
}

let isCycleRunning = false;

async function runSyncCycle() {
  if (isCycleRunning) return;
  isCycleRunning = true;
  try {
    const devices = await fetchActiveLanDevices();
    console.log(\`[\${new Date().toLocaleString()}] Sincronizando \${devices.length} reloj(es) LAN registrados en CemenQtime...\`);
    if (devices.length === 0) {
      console.log('  (No hay relojes en modo "Agente Red Local" registrados en CemenQtime todav\xEDa)');
      return;
    }

    for (let i = 0; i < devices.length; i++) {
      const dev = devices[i];
      const tag = \`[\${i + 1}/\${devices.length}] \${dev.name} (\${dev.ip}:\${dev.port || 4370})\`;
      try {
        const punches = await readLogsFromDevice(dev);
        const res = await fetch(\`\${SERVER_URL}/api/biometric/push\`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-agent-token': AGENT_TOKEN,
          },
          body: JSON.stringify({
            deviceId: dev.id,
            deviceName: dev.name,
            ip: dev.ip,
            punches,
          }),
        });
        const json = await res.json();
        console.log(\`  \u2713 \${tag}: \${punches.length} le\xEDdas, \${json.added ?? 0} nuevas enviadas.\`);
      } catch (err) {
        console.error(\`  \u2717 \${tag}: \${err.message}\`);
        await fetch(\`\${SERVER_URL}/api/biometric/push\`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-agent-token': AGENT_TOKEN },
          body: JSON.stringify({ deviceId: dev.id, deviceName: dev.name, ip: dev.ip, error: err.message, punches: [] }),
        }).catch(() => {});
      }
      if (i + 1 < devices.length) await sleep(350);
    }
  } finally {
    isCycleRunning = false;
  }
}

runSyncCycle();
setInterval(runSyncCycle, INTERVAL_MINUTES * 60 * 1000);
`;
}

// server.ts
var PORT = Number(process.env.PORT) || 3e3;
var DATA_DIR = process.env.CEMENQTIME_DATA_DIR ? path.resolve(process.env.CEMENQTIME_DATA_DIR) : path.resolve(process.cwd(), "data");
var UPLOADS_DIR = path.join(DATA_DIR, "uploads");
var DB_FILE = path.join(DATA_DIR, "portal_db.json");
var BIOMETRIC_HUB_FILE = path.join(DATA_DIR, "biometric_hub.json");
var WHATSAPP_BOT_FILE = path.join(DATA_DIR, "whatsapp_bot_config.json");
var PERSISTENT_BACKUP_DIR = path.join(os.homedir(), ".cemenqtime_data");
var PERSISTENT_BACKUP_UPLOADS_DIR = path.join(PERSISTENT_BACKUP_DIR, "uploads");
var PERSISTENT_BACKUP_DB_FILE = path.join(PERSISTENT_BACKUP_DIR, "portal_db.json");
var PERSISTENT_BACKUP_BIOMETRIC_FILE = path.join(PERSISTENT_BACKUP_DIR, "biometric_hub.json");
var PERSISTENT_BACKUP_WHATSAPP_FILE = path.join(PERSISTENT_BACKUP_DIR, "whatsapp_bot_config.json");
function renderServerEmailTemplate(template, vars) {
  let out = template || "";
  Object.entries(vars).forEach(([k, v]) => {
    out = out.replace(new RegExp(`\\{${k}\\}`, "gi"), v ?? "");
  });
  return out;
}
function buildSupervisorPortalLink(baseUrl, semanaNumero, supervisorName) {
  const fallbackOrigin = process.env.APP_URL || `http://localhost:${PORT}`;
  const rawBase = String(baseUrl || fallbackOrigin).trim().replace(/\/+$/, "");
  const cleanBase = /^https?:\/\//i.test(rawBase) ? rawBase : `https://${rawBase}`;
  return `${cleanBase}/?action=liberar_nomina&semana=${encodeURIComponent(
    String(semanaNumero || "")
  )}&supervisor=${encodeURIComponent(String(supervisorName || ""))}`;
}
var MAX_UPLOAD_MEMORY_CACHE_ENTRIES = 150;
var uploadMemoryCache = /* @__PURE__ */ new Map();
var mirrorBackupQueue = Promise.resolve();
var isCheckingExpiringReminders = false;
function setUploadMemoryCache(key, value) {
  if (uploadMemoryCache.has(key)) {
    uploadMemoryCache.delete(key);
  }
  uploadMemoryCache.set(key, value);
  while (uploadMemoryCache.size > MAX_UPLOAD_MEMORY_CACHE_ENTRIES) {
    const oldestKey = uploadMemoryCache.keys().next().value;
    if (oldestKey === void 0) break;
    uploadMemoryCache.delete(oldestKey);
  }
}
var BASE64_FIELDS = /* @__PURE__ */ new Set([
  "formatoSubidoBase64",
  "archivoFormatoBase64",
  "excelTrabajadoBase64",
  "photoBase64"
]);
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  try {
    if (!fs.existsSync(PERSISTENT_BACKUP_DIR)) {
      fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
    }
    if (!fs.existsSync(PERSISTENT_BACKUP_UPLOADS_DIR)) {
      fs.mkdirSync(PERSISTENT_BACKUP_UPLOADS_DIR, { recursive: true });
    }
  } catch {
  }
}
function offloadBase64String(raw, fieldName) {
  if (!raw || typeof raw !== "string" || raw.length < 256 || raw.startsWith("@upload:")) {
    return raw;
  }
  try {
    ensureDataDir();
    const hash = crypto.createHash("sha1").update(raw).digest("hex");
    const fileName = `${fieldName}_${hash}.b64`;
    const filePath = path.join(UPLOADS_DIR, fileName);
    if (!fs.existsSync(filePath)) {
      const tmpUpload = `${filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpUpload, raw, "utf-8");
      fs.renameSync(tmpUpload, filePath);
    }
    try {
      const backupUploadPath = path.join(PERSISTENT_BACKUP_UPLOADS_DIR, fileName);
      if (!fs.existsSync(backupUploadPath)) {
        fs.writeFileSync(backupUploadPath, raw, "utf-8");
      }
    } catch {
    }
    setUploadMemoryCache(fileName, raw);
    return `@upload:${fileName}`;
  } catch (err) {
    console.warn("No se pudo externalizar adjunto base64 a disco:", err);
    return raw;
  }
}
function hydrateBase64String(ref) {
  if (!ref || typeof ref !== "string" || !ref.startsWith("@upload:")) {
    return ref;
  }
  const fileName = path.basename(ref.slice("@upload:".length));
  if (!fileName) return "";
  const cached = uploadMemoryCache.get(fileName);
  if (cached !== void 0) return cached;
  try {
    const filePath = path.join(UPLOADS_DIR, fileName);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf-8");
      setUploadMemoryCache(fileName, content);
      return content;
    }
    const backupFilePath = path.join(PERSISTENT_BACKUP_UPLOADS_DIR, fileName);
    if (fs.existsSync(backupFilePath)) {
      const content = fs.readFileSync(backupFilePath, "utf-8");
      try {
        fs.writeFileSync(filePath, content, "utf-8");
      } catch {
      }
      setUploadMemoryCache(fileName, content);
      return content;
    }
  } catch (err) {
    console.warn("Error leyendo adjunto desde data/uploads:", err);
  }
  return "";
}
var BASE64_CONTAINER_KEYS = /* @__PURE__ */ new Set([
  "incidents",
  "releases",
  "dispersals",
  "reportes",
  "fieldCheckins"
]);
function transformBase64FieldsDeep(node, mode, isRoot = true) {
  if (node === null || node === void 0 || typeof node !== "object") {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((item) => transformBase64FieldsDeep(item, mode, false));
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (isRoot && !BASE64_CONTAINER_KEYS.has(k)) {
      out[k] = v;
      continue;
    }
    if (BASE64_FIELDS.has(k) && typeof v === "string" && v.length > 0) {
      out[k] = mode === "offload" ? offloadBase64String(v, k) : hydrateBase64String(v);
    } else if (v !== null && typeof v === "object") {
      out[k] = transformBase64FieldsDeep(v, mode, false);
    } else {
      out[k] = v;
    }
  }
  return out;
}
var cachedMemoryDb = null;
var cachedDiskMtimeMs = 0;
var cachedStateJson = null;
var cachedStateGzip = null;
function invalidatePortalStateHttpCache() {
  cachedStateJson = null;
  cachedStateGzip = null;
}
function readDatabase() {
  try {
    ensureDataDir();
    if (!fs.existsSync(DB_FILE) && fs.existsSync(PERSISTENT_BACKUP_DB_FILE)) {
      try {
        fs.copyFileSync(PERSISTENT_BACKUP_DB_FILE, DB_FILE);
      } catch (copyErr) {
        console.warn("Error restaurando espejo de base de datos:", copyErr);
      }
    }
    const targetFile = fs.existsSync(DB_FILE) ? DB_FILE : fs.existsSync(PERSISTENT_BACKUP_DB_FILE) ? PERSISTENT_BACKUP_DB_FILE : null;
    if (!targetFile) {
      cachedMemoryDb = {};
      cachedDiskMtimeMs = 0;
      return cachedMemoryDb;
    }
    const stat = fs.statSync(targetFile);
    if (cachedMemoryDb && stat.mtimeMs === cachedDiskMtimeMs) {
      return cachedMemoryDb;
    }
    const raw = fs.readFileSync(targetFile, "utf-8");
    const parsed = JSON.parse(raw);
    cachedMemoryDb = transformBase64FieldsDeep(parsed, "hydrate");
    cachedDiskMtimeMs = stat.mtimeMs;
    invalidatePortalStateHttpCache();
    return cachedMemoryDb;
  } catch (err) {
    console.warn("Error leyendo base de datos local:", err);
    return cachedMemoryDb || {};
  }
}
function normalizeEmpIdServer(id) {
  if (id === null || id === void 0) return "";
  const str = String(id).trim();
  if (!str) return "";
  const parsed = parseInt(str, 10);
  return isNaN(parsed) ? str : parsed.toString().padStart(5, "0");
}
function mergeReportListsPreservingSupervisorEdits(currentList, incomingList, sameWeek) {
  if (!Array.isArray(incomingList)) return currentList;
  if (!sameWeek || !Array.isArray(currentList) || currentList.length === 0) return incomingList;
  const currentByEmp = /* @__PURE__ */ new Map();
  for (const rep of currentList) {
    const id = normalizeEmpIdServer(rep?.empleado?.id);
    if (id) currentByEmp.set(id, rep);
  }
  return incomingList.map((incRep) => {
    const id = normalizeEmpIdServer(incRep?.empleado?.id);
    const curRep = id ? currentByEmp.get(id) : void 0;
    if (!curRep || !Array.isArray(curRep.dias) || !Array.isArray(incRep?.dias)) {
      return incRep;
    }
    let anyPreserved = false;
    const mergedDias = incRep.dias.map((incDay) => {
      const curDay = curRep.dias.find((d) => d?.isoDate === incDay?.isoDate);
      if (!curDay) return incDay;
      const curEdited = Boolean(curDay.modificadoPorSupervisor) || curDay.horasExtrasAutorizadas !== void 0 || Boolean(curDay.notaSupervisorDia) || Boolean(curDay.formatoSubidoNombre);
      const incEdited = Boolean(incDay?.modificadoPorSupervisor) || incDay?.horasExtrasAutorizadas !== void 0 || Boolean(incDay?.notaSupervisorDia) || Boolean(incDay?.formatoSubidoNombre);
      if (curEdited && !incEdited) {
        anyPreserved = true;
        return {
          ...curDay,
          horarioProgramado: incDay.horarioProgramado ?? curDay.horarioProgramado
        };
      }
      return incDay;
    });
    if (!anyPreserved) return incRep;
    let sumNormal = 0;
    let sumExtra = 0;
    let asistencias = 0;
    let faltas = 0;
    let retardos = 0;
    for (const d of mergedDias) {
      sumNormal += Number(d.hNormal) || 0;
      if (d.horasExtrasAutorizadas === true) {
        sumExtra += Number(d.hExtra) || 0;
      }
      const incUp = String(d.incidencia || "").toUpperCase();
      if (d.incidencia === "Asistencia" || d.modificadoPorSupervisor && !incUp.includes("FALTA") && !incUp.includes("SIN GOCE") && !incUp.includes("RETARDO") && Number(d.hNormal) > 0) {
        asistencias++;
      } else if (incUp.includes("FALTA")) {
        faltas++;
      } else if (incUp.includes("RETARDO")) {
        retardos++;
      }
    }
    return {
      ...incRep,
      dias: mergedDias,
      totalNormal: sumNormal,
      totalExtra: sumExtra,
      asistencias,
      faltas,
      retardos,
      asistenciaPerfecta: faltas === 0 && retardos === 0 && asistencias > 0
    };
  });
}
function writeDatabase(partial) {
  ensureDataDir();
  const current = readDatabase();
  const currentEmailTime = current.emailConfig?.updatedAt ? new Date(current.emailConfig.updatedAt).getTime() : 0;
  const incomingEmailTime = partial.emailConfig?.updatedAt ? new Date(partial.emailConfig.updatedAt).getTime() : 0;
  const isIncomingEmailOlder = currentEmailTime > 0 && incomingEmailTime > 0 && incomingEmailTime < currentEmailTime;
  const cleanIncomingEmail = partial.emailConfig && typeof partial.emailConfig === "object" ? {
    ...partial.emailConfig,
    smtpPass: partial.emailConfig.smtpPass === "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" ? current.emailConfig?.smtpPass || "" : partial.emailConfig.smtpPass
  } : void 0;
  const mergedEmailConfig = cleanIncomingEmail ? isIncomingEmailOlder ? { ...cleanIncomingEmail, ...current.emailConfig || {} } : { ...current.emailConfig || {}, ...cleanIncomingEmail } : current.emailConfig;
  const mergedConfig = partial.config && typeof partial.config === "object" ? {
    ...current.config || {},
    ...partial.config,
    ...mergedEmailConfig ? { emailServer: mergedEmailConfig } : {}
  } : mergedEmailConfig && current.config ? { ...current.config, emailServer: mergedEmailConfig } : current.config;
  const sameWeek = !partial.selectedWeek || !current.selectedWeek || partial.selectedWeek === current.selectedWeek;
  const explicitClearReportes = Boolean(partial.clearReportes);
  const explicitDeleteDispersal = Boolean(partial.deleteDispersal);
  const mergedReportes = Array.isArray(partial.reportes) ? partial.reportes.length === 0 ? explicitClearReportes ? [] : current.reportes : mergeReportListsPreservingSupervisorEdits(current.reportes, partial.reportes, sameWeek) : current.reportes;
  let mergedDispersals = current.dispersals;
  if (Array.isArray(partial.dispersals)) {
    if (partial.dispersals.length === 0 && Array.isArray(current.dispersals) && current.dispersals.length > 0 && !explicitDeleteDispersal) {
      mergedDispersals = current.dispersals;
    } else {
      const incomingMerged = partial.dispersals.map((incDisp) => {
        const curDisp = Array.isArray(current.dispersals) ? current.dispersals.find(
          (d) => d?.semanaNumero === incDisp?.semanaNumero || d?.id === incDisp?.id
        ) : void 0;
        if (curDisp && Array.isArray(curDisp.reportesSnapshot) && curDisp.reportesSnapshot.length > 0) {
          if (Array.isArray(incDisp?.reportesSnapshot) && incDisp.reportesSnapshot.length > 0) {
            return {
              ...incDisp,
              reportesSnapshot: mergeReportListsPreservingSupervisorEdits(
                curDisp.reportesSnapshot,
                incDisp.reportesSnapshot,
                true
              )
            };
          }
          return {
            ...incDisp,
            reportesSnapshot: curDisp.reportesSnapshot
          };
        }
        return incDisp;
      });
      if (!explicitDeleteDispersal && Array.isArray(current.dispersals)) {
        const incomingWeeks = new Set(incomingMerged.map((d) => d?.semanaNumero));
        const missingFromIncoming = current.dispersals.filter(
          (d) => d && !incomingWeeks.has(d.semanaNumero)
        );
        mergedDispersals = [...incomingMerged, ...missingFromIncoming];
      } else {
        mergedDispersals = incomingMerged;
      }
    }
  }
  const replaceEmpleadosDB = Boolean(partial.replaceEmpleadosDB);
  const deletedEmployeeIds = Array.isArray(partial.deletedEmployeeIds) ? new Set(partial.deletedEmployeeIds.map((id) => normalizeEmpIdServer(id))) : null;
  let mergedEmpleadosDB = current.empleadosDB;
  if (partial.empleadosDB && typeof partial.empleadosDB === "object") {
    if (replaceEmpleadosDB) {
      mergedEmpleadosDB = { ...partial.empleadosDB };
    } else {
      const nextEmpDB = {};
      Object.entries(current.empleadosDB || {}).forEach(([k, v]) => {
        const normId = normalizeEmpIdServer(v?.id || k) || k;
        if (!deletedEmployeeIds || !deletedEmployeeIds.has(normId)) {
          nextEmpDB[normId] = { ...v, id: normId };
        }
      });
      Object.entries(partial.empleadosDB).forEach(([k, v]) => {
        if (!v || typeof v !== "object") return;
        const inc = v;
        const normId = normalizeEmpIdServer(inc.id || k) || k;
        if (deletedEmployeeIds && deletedEmployeeIds.has(normId)) return;
        const existing = nextEmpDB[normId];
        if (existing) {
          const keepCustomList = Boolean(existing.listaPersonalizada && !inc.listaPersonalizada);
          nextEmpDB[normId] = {
            ...existing,
            ...inc,
            id: normId,
            nombre: inc.nombre || existing.nombre,
            jefe: keepCustomList ? existing.jefe : inc.jefe && inc.jefe !== "GENERAL" && inc.jefe !== "General" ? inc.jefe : existing.jefe || inc.jefe,
            listaPersonalizada: keepCustomList ? true : Boolean(inc.listaPersonalizada),
            horario: inc.horario || existing.horario || "",
            empresa: inc.empresa || existing.empresa || "",
            origenArchivo: inc.origenArchivo || existing.origenArchivo || ""
          };
        } else {
          nextEmpDB[normId] = { ...inc, id: normId };
        }
      });
      mergedEmpleadosDB = nextEmpDB;
    }
  } else if (deletedEmployeeIds && current.empleadosDB) {
    const nextEmpDB = {};
    Object.entries(current.empleadosDB).forEach(([k, v]) => {
      const normId = normalizeEmpIdServer(v?.id || k) || k;
      if (!deletedEmployeeIds.has(normId)) {
        nextEmpDB[normId] = v;
      }
    });
    mergedEmpleadosDB = nextEmpDB;
  }
  const incomingDeletedUserIds = Array.isArray(partial.deletedUserIds) ? partial.deletedUserIds.map((id) => String(id || "").trim()).filter(Boolean) : [];
  const existingDeletedUserIds = Array.isArray(current.deletedUserIds) ? current.deletedUserIds.map((id) => String(id || "").trim()).filter(Boolean) : [];
  const mergedDeletedUserIdsSet = /* @__PURE__ */ new Set([
    ...existingDeletedUserIds,
    ...incomingDeletedUserIds
  ]);
  let mergedUsers = current.users;
  if (Array.isArray(partial.users)) {
    const userMap = /* @__PURE__ */ new Map();
    if (Array.isArray(current.users)) {
      for (const u of current.users) {
        const uid = String(u?.id || "").trim();
        if (uid && !mergedDeletedUserIdsSet.has(uid)) {
          userMap.set(uid, u);
        }
      }
    }
    const incomingList = partial.users;
    const defaultIds = /* @__PURE__ */ new Set(["user_admin", "user_rh", "user_sup_oscar", "user_sup_eudis"]);
    const isIncomingOnlyDefaultSeed = incomingList.length <= 4 && incomingList.every((u) => defaultIds.has(String(u?.id || ""))) && userMap.size > incomingList.length;
    for (const incU of incomingList) {
      const uid = String(incU?.id || "").trim();
      if (!uid || mergedDeletedUserIdsSet.has(uid)) continue;
      const existingU = userMap.get(uid);
      if (existingU) {
        if (isIncomingOnlyDefaultSeed) {
          continue;
        }
        userMap.set(uid, { ...existingU, ...incU });
      } else {
        userMap.set(uid, incU);
      }
    }
    mergedUsers = Array.from(userMap.values());
  } else if (incomingDeletedUserIds.length > 0 && Array.isArray(current.users)) {
    mergedUsers = current.users.filter(
      (u) => u?.id && !mergedDeletedUserIdsSet.has(String(u.id).trim())
    );
  }
  const incomingDeletedHorarios = Array.isArray(partial.deletedHorarioCodes) ? partial.deletedHorarioCodes.map((c) => String(c || "").trim().toUpperCase()).filter(Boolean) : [];
  const existingDeletedHorarios = Array.isArray(current.deletedHorarioCodes) ? current.deletedHorarioCodes.map((c) => String(c || "").trim().toUpperCase()).filter(Boolean) : [];
  const mergedDeletedHorariosSet = /* @__PURE__ */ new Set([
    ...existingDeletedHorarios,
    ...incomingDeletedHorarios
  ]);
  let mergedHorarios = current.horarios;
  if (partial.horarios && typeof partial.horarios === "object") {
    const nextHor = {};
    Object.entries(current.horarios || {}).forEach(([code, cfg]) => {
      if (!mergedDeletedHorariosSet.has(code.trim().toUpperCase())) {
        nextHor[code] = cfg;
      }
    });
    Object.entries(partial.horarios).forEach(([code, cfg]) => {
      if (!mergedDeletedHorariosSet.has(code.trim().toUpperCase())) {
        nextHor[code] = cfg;
      }
    });
    mergedHorarios = nextHor;
  } else if (incomingDeletedHorarios.length > 0 && current.horarios) {
    const nextHor = {};
    Object.entries(current.horarios).forEach(([code, cfg]) => {
      if (!mergedDeletedHorariosSet.has(code.trim().toUpperCase())) {
        nextHor[code] = cfg;
      }
    });
    mergedHorarios = nextHor;
  }
  const mergedReleases = partial.releases && typeof partial.releases === "object" ? explicitDeleteDispersal ? { ...partial.releases } : { ...current.releases || {}, ...partial.releases } : current.releases;
  let mergedIncidents = current.incidents;
  if (Array.isArray(partial.incidents)) {
    const incMap = /* @__PURE__ */ new Map();
    if (Array.isArray(current.incidents)) {
      for (const inc of current.incidents) {
        if (inc?.id) incMap.set(String(inc.id), inc);
      }
    }
    for (const inc of partial.incidents) {
      if (!inc?.id) continue;
      const existing = incMap.get(String(inc.id));
      if (existing && existing.status !== "pendiente" && inc.status === "pendiente") {
        continue;
      }
      incMap.set(String(inc.id), existing ? { ...existing, ...inc } : inc);
    }
    mergedIncidents = Array.from(incMap.values());
  }
  const mergedAsignaciones = partial.asignaciones && typeof partial.asignaciones === "object" ? { ...current.asignaciones || {}, ...partial.asignaciones } : current.asignaciones;
  const replaceEventosDB = Boolean(partial.replaceEventosDB);
  let mergedEventosDB = current.eventosDB;
  if (partial.eventosDB && typeof partial.eventosDB === "object") {
    if (replaceEventosDB) {
      mergedEventosDB = { ...partial.eventosDB };
    } else {
      const nextEvt = { ...current.eventosDB || {} };
      Object.entries(partial.eventosDB).forEach(([empId, empDates]) => {
        if (!empDates || typeof empDates !== "object") return;
        nextEvt[empId] = {
          ...nextEvt[empId] || {},
          ...empDates
        };
      });
      mergedEventosDB = nextEvt;
    }
  }
  const cleanPartial = { ...partial };
  delete cleanPartial.replaceEmpleadosDB;
  delete cleanPartial.deletedEmployeeIds;
  delete cleanPartial.deletedUserIds;
  delete cleanPartial.deletedHorarioCodes;
  delete cleanPartial.replaceEventosDB;
  delete cleanPartial.clearReportes;
  delete cleanPartial.deleteDispersal;
  if (cleanPartial.resumen === null && !explicitClearReportes && current.resumen) {
    cleanPartial.resumen = current.resumen;
  }
  const mergedEvaluationCampaigns = Array.isArray(partial.evaluationCampaigns) ? partial.evaluationCampaigns : current.evaluationCampaigns;
  const mergedEvaluationRecords = Array.isArray(partial.evaluationRecords) ? partial.evaluationRecords : current.evaluationRecords;
  const mergedDepartmentsCatalog = Array.isArray(partial.departmentsCatalog) ? partial.departmentsCatalog : current.departmentsCatalog;
  const updated = {
    ...current,
    ...cleanPartial,
    ...mergedUsers ? { users: mergedUsers } : {},
    ...mergedDeletedUserIdsSet.size > 0 ? { deletedUserIds: Array.from(mergedDeletedUserIdsSet) } : {},
    ...mergedHorarios ? { horarios: mergedHorarios } : {},
    ...mergedDeletedHorariosSet.size > 0 ? { deletedHorarioCodes: Array.from(mergedDeletedHorariosSet) } : {},
    ...mergedReleases ? { releases: mergedReleases } : {},
    ...mergedIncidents ? { incidents: mergedIncidents } : {},
    ...mergedEmpleadosDB ? { empleadosDB: mergedEmpleadosDB } : {},
    ...mergedAsignaciones ? { asignaciones: mergedAsignaciones } : {},
    ...mergedEventosDB ? { eventosDB: mergedEventosDB } : {},
    ...mergedReportes ? { reportes: mergedReportes } : {},
    ...mergedDispersals ? { dispersals: mergedDispersals } : {},
    ...mergedConfig ? { config: mergedConfig } : {},
    ...mergedEmailConfig ? { emailConfig: mergedEmailConfig } : {},
    ...mergedEvaluationCampaigns !== void 0 ? { evaluationCampaigns: mergedEvaluationCampaigns } : {},
    ...mergedEvaluationRecords !== void 0 ? { evaluationRecords: mergedEvaluationRecords } : {},
    ...mergedDepartmentsCatalog !== void 0 ? { departmentsCatalog: mergedDepartmentsCatalog } : {},
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const diskSnapshot = transformBase64FieldsDeep(updated, "offload");
  const serializedJson = JSON.stringify(diskSnapshot);
  const uniqueSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`;
  const tmpFile = `${DB_FILE}.tmp.${uniqueSuffix}`;
  fs.writeFileSync(tmpFile, serializedJson, "utf-8");
  fs.renameSync(tmpFile, DB_FILE);
  const tmpBackup = `${PERSISTENT_BACKUP_DB_FILE}.tmp.${uniqueSuffix}`;
  mirrorBackupQueue = mirrorBackupQueue.then(() => fs.promises.writeFile(tmpBackup, serializedJson, "utf-8")).then(() => fs.promises.rename(tmpBackup, PERSISTENT_BACKUP_DB_FILE)).catch(() => {
    fs.promises.unlink(tmpBackup).catch(() => {
    });
  });
  invalidatePortalStateHttpCache();
  try {
    cachedMemoryDb = updated;
    cachedDiskMtimeMs = fs.statSync(DB_FILE).mtimeMs;
  } catch {
    cachedMemoryDb = updated;
  }
  return updated;
}
function resolveEmailConfig(override) {
  const db = readDatabase();
  const fromConfig = db.config?.emailServer || {};
  const fromRoot = db.emailConfig || {};
  const cleanOverride = override && typeof override === "object" ? {
    ...override,
    ...override.smtpPass === "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" ? { smtpPass: fromRoot.smtpPass || fromConfig.smtpPass || "" } : {}
  } : {};
  return {
    textoBotonCorreo: "Ir al Sistema a Revisar y Liberar N\xF3mina",
    asuntoDispersion: "[CemenQtime] N\xF3mina Semana {semana} Lista para Validaci\xF3n \u2014 {supervisor}",
    mensajeDispersion: "Hola {nombre},\n\nTu lista de asistencia de la Semana {semana} ({periodo}) ha sido dispersada por {dispersado_por}.\n\nTienes una n\xF3mina pendiente por revisar, autorizar tiempos extras o formatos y liberar antes del {fecha_limite} ({horas_limite} horas de plazo).",
    activarAlertaPorVencer: true,
    horasAntesVencimiento: 2,
    asuntoPorVencer: "\u26A0\uFE0F [URGENTE] Tu tiempo para liberar la N\xF3mina Semana {semana} est\xE1 por finalizar \u2014 {supervisor}",
    mensajePorVencer: "Hola {nombre},\n\nTe recordamos que tienes la N\xF3mina de la Semana {semana} ({periodo}) pendiente de liberar y el tiempo asignado est\xE1 a punto de finalizar (restan aprox. {tiempo_restante}).\n\nFecha y hora l\xEDmite: {fecha_limite}.\nPor favor ingresa de inmediato al portal para concluir la revisi\xF3n y liberar tu lista.",
    ...fromConfig,
    ...fromRoot,
    ...cleanOverride
  };
}
function createSmtpTransporter(emailConfig, timeoutMs = 8e3) {
  const cleanUser = String(emailConfig.smtpUser || "").trim();
  const rawPass = String(emailConfig.smtpPass || "").trim();
  const host = String(
    emailConfig.smtpHost || (cleanUser.toLowerCase().includes("@gmail") ? "smtp.gmail.com" : "smtp.office365.com")
  ).trim();
  const port = Number(emailConfig.smtpPort) || 587;
  const secure = Boolean(emailConfig.smtpSecure) || port === 465;
  const isGoogleHost = host.toLowerCase().includes("gmail") || cleanUser.toLowerCase().includes("@gmail");
  const cleanPass = isGoogleHost && /^[a-zA-Z]{4}(\s+[a-zA-Z]{4}){3}$/.test(rawPass) ? rawPass.replace(/\s+/g, "") : rawPass;
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user: cleanUser,
      pass: cleanPass
    },
    connectionTimeout: timeoutMs
  });
  return { transporter, cleanUser, cleanPass, host, port, secure };
}
async function checkAndSendExpiringReminders(options) {
  if (isCheckingExpiringReminders && !options?.forceTest) {
    return { checked: false, remindersSent: 0, smtpSent: 0, details: ["Revisi\xF3n ya en curso"] };
  }
  isCheckingExpiringReminders = true;
  try {
    const db = readDatabase();
    const emailCfg = resolveEmailConfig(options?.overrideEmailConfig);
    if (!options?.forceTest && emailCfg.activarAlertaPorVencer === false) {
      return { checked: false, remindersSent: 0, smtpSent: 0, details: ["Alerta por vencer desactivada"] };
    }
    const horasUmbral = Number(emailCfg.horasAntesVencimiento ?? 2) || 2;
    const umbralMs = horasUmbral * 36e5;
    const nowMs = Date.now();
    const nowISO = (/* @__PURE__ */ new Date()).toISOString();
    if (options?.forceTest) {
      if (!emailCfg.smtpUser || !emailCfg.smtpPass) {
        return {
          checked: true,
          remindersSent: 0,
          smtpSent: 0,
          details: ["Configura y guarda tus credenciales SMTP primero para enviar el correo de prueba."]
        };
      }
      const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8e3);
      const actionUrl = buildSupervisorPortalLink(emailCfg.portalUrl, "43", "OSCAR VALENZUELA");
      const buttonLabel = (emailCfg.textoBotonCorreo || "").trim() || "Ir al Sistema a Revisar y Liberar N\xF3mina";
      const sampleVars = {
        supervisor: "OSCAR VALENZUELA",
        nombre: "\xD3scar Valenzuela (Supervisor)",
        semana: "43",
        periodo: "2026-10-22 al 2026-10-28",
        dispersado_por: "Recursos Humanos",
        fecha_limite: new Date(nowMs + umbralMs).toLocaleString("es-MX", {
          weekday: "long",
          day: "2-digit",
          month: "short",
          hour: "2-digit",
          minute: "2-digit"
        }),
        horas_limite: "24",
        tiempo_restante: `${horasUmbral} hora(s)`,
        url_portal: actionUrl
      };
      const subject = renderServerEmailTemplate(
        emailCfg.asuntoPorVencer || "\u26A0\uFE0F [URGENTE] Tu tiempo para liberar la N\xF3mina Semana {semana} est\xE1 por finalizar \u2014 {supervisor}",
        sampleVars
      );
      const bodyText = renderServerEmailTemplate(
        emailCfg.mensajePorVencer || "Hola {nombre}, el plazo para liberar la n\xF3mina de la Semana {semana} vence en {tiempo_restante} ({fecha_limite}).",
        sampleVars
      );
      await transporter.sendMail({
        from: `"${emailCfg.smtpFromName || "CemenQtime N\xF3minas"}" <${cleanUser}>`,
        to: cleanUser,
        subject: `[PRUEBA] ${subject}`,
        text: `${bodyText}

\u{1F449} ${buttonLabel}:
${actionUrl}`,
        html: `
        <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #fecaca; border-radius: 14px; overflow: hidden;">
          <div style="background: #7f1d1d; padding: 18px 24px; color: #ffffff;">
            <div style="color: #fca5a5; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime \xB7 Alerta Autom\xE1tica por Vencimiento</div>
            <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">\u23F3 Tiempo L\xEDmite a Punto de Finalizar</h2>
          </div>
          <div style="padding: 24px;">
            <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6;">${bodyText}</div>
            <div style="background: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 14px 16px; margin-top: 18px;">
              <div style="color: #b91c1c; font-weight: bold; font-size: 12px; text-transform: uppercase;">Tiempo Restante Estimado: ${sampleVars.tiempo_restante}</div>
              <div style="color: #0f172a; font-size: 13px; font-weight: bold; margin-top: 4px;">Vence el: ${sampleVars.fecha_limite}</div>
            </div>
            <div style="text-align: center; margin: 24px 0 12px 0;">
              <a href="${actionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #b91c1c; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(185, 28, 28, 0.25);">
                ${buttonLabel} &rarr;
              </a>
              <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                \xBFNo puedes ver el bot\xF3n? Haz clic o copia este enlace:<br/>
                <a href="${actionUrl}" style="color: #b91c1c; word-break: break-all;">${actionUrl}</a>
              </div>
            </div>
          </div>
        </div>
      `
      });
      return {
        checked: true,
        remindersSent: 1,
        smtpSent: 1,
        details: [`Correo de prueba de alerta por vencimiento enviado a ${cleanUser}`]
      };
    }
    const dispersals = Array.isArray(db.dispersals) ? db.dispersals : [];
    const releases = db.releases && typeof db.releases === "object" ? db.releases : {};
    const users = Array.isArray(db.users) ? db.users : [];
    const notifications = Array.isArray(db.notifications) ? db.notifications : [];
    let remindersSent = 0;
    let smtpSent = 0;
    let dbModified = false;
    const details = [];
    for (const disp of dispersals) {
      if (!disp || disp.cancelada || !disp.limiteLiberacion) continue;
      const deadlineMs = new Date(disp.limiteLiberacion).getTime();
      if (isNaN(deadlineMs)) continue;
      const remainingMs = deadlineMs - nowMs;
      if (remainingMs <= 0 || remainingMs > umbralMs) continue;
      const alreadyReminded = Array.isArray(disp.recordatoriosVencimientoEnviados) ? disp.recordatoriosVencimientoEnviados.map((s) => String(s).toUpperCase()) : [];
      const notifiedSups = Array.isArray(disp.supervisoresNotificados) ? disp.supervisoresNotificados.map((s) => String(s).toUpperCase()) : [];
      const pendingSupsToRemind = notifiedSups.filter((supName) => {
        if (alreadyReminded.includes(supName)) return false;
        const relKey = `${disp.semanaNumero}_${supName}`;
        const rel = releases[relKey];
        return !rel || rel.status !== "liberado";
      });
      if (pendingSupsToRemind.length === 0) continue;
      const minsLeft = Math.max(1, Math.round(remainingMs / 6e4));
      const hoursLeft = Math.floor(minsLeft / 60);
      const remMins = minsLeft % 60;
      const tiempoRestanteStr = hoursLeft > 0 ? `${hoursLeft}h ${remMins}m` : `${minsLeft} minutos`;
      const limiteFormatted = new Date(deadlineMs).toLocaleString("es-MX", {
        weekday: "long",
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit"
      });
      for (const supName of pendingSupsToRemind) {
        const matchedUser = users.find((u) => {
          if (!u || !u.active || u.role !== "supervisor") return false;
          const supMain = String(u.supervisorName || "").trim().toUpperCase();
          const assigned = Array.isArray(u.assignedLists) ? u.assignedLists.map((l) => String(l).trim().toUpperCase()) : [];
          return supMain === supName || assigned.includes(supName);
        });
        const recipientEmail = matchedUser?.email || `${supName.toLowerCase().replace(/\s+/g, ".")}@empresa.com`;
        const recipientName = matchedUser?.name || supName;
        const actionUrl = buildSupervisorPortalLink(emailCfg.portalUrl, disp.semanaNumero, supName);
        const buttonLabel = (emailCfg.textoBotonCorreo || "").trim() || "Ir al Sistema a Revisar y Liberar N\xF3mina";
        const vars = {
          supervisor: supName,
          nombre: recipientName,
          semana: String(disp.semanaNumero),
          periodo: String(disp.semanaPeriodo || "").replace("|", " al "),
          dispersado_por: String(disp.dispersadoPor || "N\xF3minas / RH"),
          fecha_limite: limiteFormatted,
          horas_limite: String(disp.horasLimite || 24),
          tiempo_restante: tiempoRestanteStr,
          url_portal: actionUrl
        };
        const subject = renderServerEmailTemplate(
          emailCfg.asuntoPorVencer || "\u26A0\uFE0F [URGENTE] Tu tiempo para liberar la N\xF3mina Semana {semana} est\xE1 por finalizar \u2014 {supervisor}",
          vars
        );
        const bodyText = renderServerEmailTemplate(
          emailCfg.mensajePorVencer || "Hola {nombre},\n\nTe recordamos que tienes la N\xF3mina de la Semana {semana} ({periodo}) pendiente de liberar y el tiempo asignado est\xE1 a punto de finalizar (restan aprox. {tiempo_restante}).\n\nFecha y hora l\xEDmite: {fecha_limite}.\nPor favor ingresa de inmediato al portal para concluir la revisi\xF3n y liberar tu lista.",
          vars
        );
        const newNotif = {
          id: `notif_exp_${disp.semanaNumero}_${supName.replace(/\s+/g, "_")}_${Date.now()}`,
          targetSupervisor: supName,
          targetUserId: matchedUser?.id,
          recipientEmail,
          semanaNumero: disp.semanaNumero,
          semanaPeriodo: disp.semanaPeriodo,
          titulo: `\u23F3 Tiempo por Vencer (${tiempoRestanteStr}) \u2014 N\xF3mina Semana ${disp.semanaNumero}`,
          mensaje: bodyText,
          enviadoPor: "Alerta Autom\xE1tica de Vencimiento",
          fechaEnvio: nowISO,
          leida: false,
          emailEnviado: Boolean(emailCfg.smtpUser && emailCfg.smtpPass)
        };
        notifications.unshift(newNotif);
        if (emailCfg.smtpUser && emailCfg.smtpPass) {
          try {
            const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8e3);
            await transporter.sendMail({
              from: `"${emailCfg.smtpFromName || "CemenQtime N\xF3minas"}" <${cleanUser}>`,
              to: recipientEmail,
              subject,
              text: `${bodyText}

\u{1F449} ${buttonLabel}:
${actionUrl}`,
              html: `
              <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #fecaca; border-radius: 14px; overflow: hidden;">
                <div style="background: #7f1d1d; padding: 18px 24px; color: #ffffff;">
                  <div style="color: #fca5a5; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime \xB7 Alerta Autom\xE1tica por Vencimiento</div>
                  <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">\u23F3 Tiempo L\xEDmite a Punto de Finalizar</h2>
                  <div style="color: #fecaca; font-size: 12px; margin-top: 4px;">Semana ${disp.semanaNumero} \xB7 Lista: ${supName}</div>
                </div>
                <div style="padding: 24px;">
                  <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6;">${bodyText}</div>
                  <div style="background: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 14px 16px; margin-top: 18px;">
                    <div style="color: #b91c1c; font-weight: bold; font-size: 12px; text-transform: uppercase;">\u23F3 Tiempo Restante: ${tiempoRestanteStr}</div>
                    <div style="color: #0f172a; font-size: 13px; font-weight: bold; margin-top: 4px;">Fecha y Hora L\xEDmite: ${limiteFormatted}</div>
                  </div>
                  <div style="text-align: center; margin: 24px 0 12px 0;">
                    <a href="${actionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #b91c1c; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(185, 28, 28, 0.25);">
                      ${buttonLabel} &rarr;
                    </a>
                    <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                      \xBFNo puedes ver el bot\xF3n? Haz clic o copia este enlace:<br/>
                      <a href="${actionUrl}" style="color: #b91c1c; word-break: break-all;">${actionUrl}</a>
                    </div>
                  </div>
                </div>
              </div>
            `
            });
            smtpSent++;
          } catch {
          }
        }
        alreadyReminded.push(supName);
        remindersSent++;
        details.push(`${supName} (${recipientEmail}) \u2014 restan ${tiempoRestanteStr}`);
      }
      disp.recordatoriosVencimientoEnviados = Array.from(new Set(alreadyReminded));
      dbModified = true;
    }
    if (dbModified) {
      writeDatabase({
        dispersals,
        notifications: notifications.slice(0, 120)
      });
    }
    return {
      checked: true,
      remindersSent,
      smtpSent,
      details
    };
  } finally {
    isCheckingExpiringReminders = false;
  }
}
var sseClients = /* @__PURE__ */ new Set();
function broadcastRealtimeEvent(payload) {
  if (sseClients.size === 0) return;
  const serialized = `data: ${JSON.stringify({
    ...payload,
    timestamp: payload.timestamp || (/* @__PURE__ */ new Date()).toISOString()
  })}

`;
  for (const client of sseClients) {
    try {
      client.res.write(serialized);
    } catch {
      sseClients.delete(client);
    }
  }
}
async function startServer() {
  const app = express();
  app.use(express.json({ limit: "50mb" }));
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "CemenQtime \u2014 Servidor RH, N\xF3minas y CONTPAQi",
      hostname: os.hostname(),
      uptime: Math.round(process.uptime()),
      storagePath: DB_FILE,
      connectedRealtimeClients: sseClients.size
    });
  });
  app.get("/api/notifications/stream", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    const clientId = String(req.query.clientId || `sse_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    const clientEntry = { id: clientId, res };
    sseClients.add(clientEntry);
    res.write(
      `data: ${JSON.stringify({
        type: "connected",
        clientId,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      })}

`
    );
    const heartbeat = setInterval(() => {
      try {
        res.write(": heartbeat\n\n");
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(clientEntry);
      }
    }, 25e3);
    req.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(clientEntry);
    });
  });
  app.get("/api/portal/state", (req, res) => {
    const db = readDatabase();
    if (!cachedStateJson) {
      cachedStateJson = JSON.stringify({
        ...db,
        serverInfo: {
          hostname: os.hostname(),
          uptime: Math.round(process.uptime()),
          storagePath: DB_FILE
        }
      });
      cachedStateGzip = null;
    }
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Accept-Encoding");
    if (acceptEncoding.includes("gzip")) {
      if (cachedStateGzip) {
        res.setHeader("Content-Encoding", "gzip");
        return res.send(cachedStateGzip);
      }
      const payloadToCompress = cachedStateJson;
      zlib.gzip(payloadToCompress, { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
        if (err) {
          return res.send(payloadToCompress);
        }
        if (cachedStateJson === payloadToCompress) {
          cachedStateGzip = compressed;
        }
        res.setHeader("Content-Encoding", "gzip");
        return res.send(compressed);
      });
      return;
    }
    return res.send(cachedStateJson);
  });
  app.post("/api/portal/sync", (req, res) => {
    try {
      const body = req.body || {};
      const emailServerFromConfig = body.config && typeof body.config === "object" && body.config.emailServer ? body.config.emailServer : void 0;
      const updated = writeDatabase({
        ...Array.isArray(body.users) ? { users: body.users } : {},
        ...Array.isArray(body.deletedUserIds) ? { deletedUserIds: body.deletedUserIds } : {},
        ...Array.isArray(body.incidents) ? { incidents: body.incidents } : {},
        ...body.releases && typeof body.releases === "object" ? { releases: body.releases } : {},
        ...Array.isArray(body.dispersals) ? { dispersals: body.dispersals } : {},
        ...body.deleteDispersal ? { deleteDispersal: true } : {},
        ...Array.isArray(body.notifications) ? { notifications: body.notifications } : {},
        ...body.empleadosDB && typeof body.empleadosDB === "object" ? { empleadosDB: body.empleadosDB } : {},
        ...Array.isArray(body.deletedEmployeeIds) ? { deletedEmployeeIds: body.deletedEmployeeIds } : {},
        ...body.replaceEmpleadosDB ? { replaceEmpleadosDB: true } : {},
        ...body.eventosDB && typeof body.eventosDB === "object" ? { eventosDB: body.eventosDB } : {},
        ...body.replaceEventosDB ? { replaceEventosDB: true } : {},
        ...body.vacacionesDB && typeof body.vacacionesDB === "object" ? { vacacionesDB: body.vacacionesDB } : {},
        ...Array.isArray(body.reportes) ? { reportes: body.reportes } : {},
        ...body.clearReportes ? { clearReportes: true } : {},
        ...body.resumen !== void 0 ? { resumen: body.resumen } : {},
        ...typeof body.selectedWeek === "string" ? { selectedWeek: body.selectedWeek } : {},
        ...body.horarios && typeof body.horarios === "object" ? { horarios: body.horarios } : {},
        ...Array.isArray(body.deletedHorarioCodes) ? { deletedHorarioCodes: body.deletedHorarioCodes } : {},
        ...body.asignaciones && typeof body.asignaciones === "object" ? { asignaciones: body.asignaciones } : {},
        ...body.config && typeof body.config === "object" ? { config: body.config } : {},
        ...body.emailConfig && typeof body.emailConfig === "object" ? { emailConfig: body.emailConfig } : emailServerFromConfig ? { emailConfig: emailServerFromConfig } : {},
        ...Array.isArray(body.evaluationCampaigns) ? { evaluationCampaigns: body.evaluationCampaigns } : {},
        ...Array.isArray(body.evaluationRecords) ? { evaluationRecords: body.evaluationRecords } : {},
        ...Array.isArray(body.departmentsCatalog) ? { departmentsCatalog: body.departmentsCatalog } : {}
      });
      const hasEmployeeChanges = body.empleadosDB && typeof body.empleadosDB === "object" || Array.isArray(body.deletedEmployeeIds);
      const shouldBroadcastReportes = Array.isArray(body.reportes) && (body.reportes.length > 0 || Boolean(body.clearReportes)) || Array.isArray(body.dispersals) && Array.isArray(updated.reportes) && updated.reportes.length > 0;
      const hasRealtimeRelevantChanges = Array.isArray(body.incidents) || Array.isArray(body.dispersals) || Array.isArray(body.notifications) || body.releases && typeof body.releases === "object" || shouldBroadcastReportes || Array.isArray(body.users) || hasEmployeeChanges || Array.isArray(body.evaluationCampaigns) || Array.isArray(body.evaluationRecords) || Array.isArray(body.departmentsCatalog);
      if (hasRealtimeRelevantChanges) {
        broadcastRealtimeEvent({
          type: "portal_sync",
          senderTabId: body.senderTabId,
          state: {
            ...Array.isArray(body.users) ? { users: updated.users } : {},
            ...Array.isArray(body.incidents) ? { incidents: updated.incidents } : {},
            ...body.releases && typeof body.releases === "object" ? { releases: updated.releases } : {},
            ...Array.isArray(body.dispersals) ? { dispersals: updated.dispersals } : {},
            ...Array.isArray(body.notifications) ? { notifications: updated.notifications } : {},
            ...Array.isArray(body.evaluationCampaigns) ? { evaluationCampaigns: updated.evaluationCampaigns } : {},
            ...Array.isArray(body.evaluationRecords) ? { evaluationRecords: updated.evaluationRecords } : {},
            ...Array.isArray(body.departmentsCatalog) ? { departmentsCatalog: updated.departmentsCatalog } : {},
            ...hasEmployeeChanges ? {
              empleadosDB: updated.empleadosDB,
              asignaciones: updated.asignaciones
            } : {},
            ...shouldBroadcastReportes ? {
              reportes: updated.reportes,
              resumen: updated.resumen,
              selectedWeek: updated.selectedWeek,
              ...body.clearReportes ? { clearReportes: true } : {}
            } : {}
          }
        });
      }
      res.json({ ok: true, updatedAt: updated.updatedAt });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/auth/login", (req, res) => {
    try {
      const { identifier, password } = req.body || {};
      const cleanId = String(identifier || "").trim().toLowerCase();
      const cleanPass = String(password || "").trim();
      if (!cleanId || !cleanPass) {
        return res.status(400).json({ ok: false, error: "Credenciales incompletas." });
      }
      const db = readDatabase();
      const usersList = Array.isArray(db.users) ? db.users : [];
      const paddedId = /^\d+$/.test(cleanId) ? cleanId.padStart(5, "0") : cleanId;
      const paddedPass = /^\d+$/.test(cleanPass) ? cleanPass.padStart(5, "0") : cleanPass;
      const matched = usersList.find((u) => {
        if (!u || !u.active) return false;
        const uName = String(u.username || "").trim().toLowerCase();
        const uEmail = String(u.email || "").trim().toLowerCase();
        const uEmpId = String(u.employeeId || "").trim().toLowerCase();
        const emailPrefix = uEmail.split("@")[0];
        const matchesIdentity = uName === cleanId || uName === paddedId || uEmail === cleanId || emailPrefix === cleanId || uEmpId && (uEmpId === cleanId || uEmpId === paddedId);
        if (!matchesIdentity) return false;
        const expectedPass = String(u.password || u.employeeId || "12345");
        return expectedPass === cleanPass || expectedPass === paddedPass;
      });
      if (!matched) {
        return res.status(401).json({
          ok: false,
          error: "Usuario, n\xFAmero de empleado o contrase\xF1a incorrectos."
        });
      }
      const { password: _omitted, ...safeUser } = matched;
      res.json({ ok: true, user: safeUser });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  const livePresenceMap = /* @__PURE__ */ new Map();
  const liveGlobalActivityFeed = [];
  function computeEffectivePresenceRecord(existing, nowMs, overrides) {
    const lastHbMs = existing.lastHeartbeatAt ? new Date(existing.lastHeartbeatAt).getTime() : 0;
    const lastActMs = existing.lastActionAt ? new Date(existing.lastActionAt).getTime() : lastHbMs;
    const elapsedHbSec = lastHbMs > 0 ? (nowMs - lastHbMs) / 1e3 : 999999;
    const elapsedActSec = lastActMs > 0 ? (nowMs - lastActMs) / 1e3 : 999999;
    let effectiveStatus = existing.status;
    if (existing.status === "offline" || elapsedHbSec > 110) {
      effectiveStatus = "offline";
    } else if (existing.status === "idle" || elapsedActSec > 90) {
      effectiveStatus = "idle";
    } else {
      effectiveStatus = "working";
    }
    return {
      ...existing,
      ...overrides,
      status: effectiveStatus,
      currentAction: effectiveStatus === "offline" ? "Desconectado del portal" : effectiveStatus === "idle" ? "En la cafeter\xEDa / Sin actividad reciente" : existing.currentAction || "Trabajando en el portal"
    };
  }
  function findMatchingPresenceForCatalogUser(u) {
    const uid = String(u.id || "").trim();
    if (uid && livePresenceMap.has(uid)) {
      return livePresenceMap.get(uid);
    }
    const uEmpNorm = normalizeEmpIdServer(u.employeeId);
    const uEmail = String(u.email || "").trim().toLowerCase();
    const uName = String(u.name || "").trim().toUpperCase();
    for (const entry of livePresenceMap.values()) {
      if (uEmpNorm && normalizeEmpIdServer(entry.employeeId) === uEmpNorm) {
        return entry;
      }
      if (uEmail && entry.email && entry.email.trim().toLowerCase() === uEmail) {
        return entry;
      }
      if (uName && entry.userName && entry.userName.trim().toUpperCase() === uName) {
        return entry;
      }
    }
    return void 0;
  }
  function buildFullPresenceSnapshot() {
    const db = cachedMemoryDb || readDatabase();
    const users = Array.isArray(db.users) ? db.users : [];
    const nowMs = Date.now();
    const result = {};
    const consumedPresenceKeys = /* @__PURE__ */ new Set();
    users.forEach((u) => {
      if (!u || !u.id) return;
      const uid = String(u.id);
      const existing = findMatchingPresenceForCatalogUser(u);
      if (existing) {
        consumedPresenceKeys.add(existing.userId);
      }
      const role = u.role === "admin" || u.role === "rh" ? u.role : "supervisor";
      const supList = u.supervisorName || (Array.isArray(u.assignedLists) && u.assignedLists.length > 0 ? u.assignedLists[0] : void 0);
      if (!existing) {
        result[uid] = {
          userId: uid,
          userName: String(u.name || "Usuario"),
          userRole: role,
          email: u.email,
          employeeId: u.employeeId,
          supervisorList: supList,
          status: "offline",
          activeTab: "offline",
          currentAction: "Desconectado del portal",
          lastActionAt: "",
          lastHeartbeatAt: "",
          recentActions: []
        };
        return;
      }
      result[uid] = computeEffectivePresenceRecord(existing, nowMs, {
        userId: uid,
        userName: String(u.name || existing.userName || "Usuario"),
        userRole: role,
        email: u.email || existing.email,
        employeeId: u.employeeId || existing.employeeId,
        supervisorList: existing.supervisorList || supList
      });
    });
    for (const [uid, existing] of livePresenceMap.entries()) {
      const computed = computeEffectivePresenceRecord(existing, nowMs);
      if (!result[uid]) {
        result[uid] = computed;
      } else if (consumedPresenceKeys.has(uid) && computed.status !== "offline") {
        result[uid] = computed;
      }
    }
    return result;
  }
  app.get("/api/portal/presence", (_req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      const snapshot = buildFullPresenceSnapshot();
      res.json({
        ok: true,
        presence: snapshot,
        activityFeed: liveGlobalActivityFeed.slice(0, 50)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/portal/presence", (req, res) => {
    try {
      const body = req.body || {};
      const userId = String(body.userId || "").trim();
      if (!userId) {
        return res.status(400).json({ ok: false, error: "userId requerido" });
      }
      const nowISO = (/* @__PURE__ */ new Date()).toISOString();
      const prev = livePresenceMap.get(userId);
      const incomingStatus = body.status === "offline" || body.status === "idle" || body.status === "working" ? body.status : "working";
      const activeTab = String(body.activeTab || prev?.activeTab || "inicio");
      const currentAction = String(
        body.currentAction || prev?.currentAction || "Trabajando en el sistema"
      );
      const userName = String(body.userName || prev?.userName || "Usuario");
      const userRole = body.userRole === "admin" || body.userRole === "rh" ? body.userRole : "supervisor";
      const supervisorList = body.supervisorList ? String(body.supervisorList) : prev?.supervisorList;
      const isActionChange = Boolean(body.recordAction) || !prev || prev.status !== incomingStatus || prev.activeTab !== activeTab || prev.supervisorList !== supervisorList || body.currentAction && body.currentAction !== prev.currentAction;
      const recentActions = prev && Array.isArray(prev.recentActions) ? [...prev.recentActions] : [];
      if (isActionChange && incomingStatus !== "offline") {
        const entry = {
          id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          userId,
          userName,
          userRole,
          action: currentAction,
          tab: activeTab,
          supervisorList,
          timestamp: nowISO
        };
        recentActions.unshift(entry);
        if (recentActions.length > 15) recentActions.length = 15;
        liveGlobalActivityFeed.unshift(entry);
        if (liveGlobalActivityFeed.length > 60) liveGlobalActivityFeed.length = 60;
      }
      const updatedUserPresence = {
        userId,
        userName,
        userRole,
        email: body.email || prev?.email,
        employeeId: body.employeeId || prev?.employeeId,
        supervisorList,
        status: incomingStatus,
        activeTab,
        currentAction,
        lastActionAt: incomingStatus === "working" && (body.recordAction || !prev || prev.status !== "working") ? nowISO : prev?.lastActionAt || nowISO,
        lastHeartbeatAt: nowISO,
        connectedSince: incomingStatus === "offline" ? void 0 : prev?.connectedSince && prev.status !== "offline" ? prev.connectedSince : nowISO,
        recentActions
      };
      livePresenceMap.set(userId, updatedUserPresence);
      const fullSnapshot = buildFullPresenceSnapshot();
      const feedSnapshot = liveGlobalActivityFeed.slice(0, 50);
      if (isActionChange) {
        broadcastRealtimeEvent({
          type: "presence_update",
          actorId: userId,
          actorName: userName,
          presence: fullSnapshot,
          activityFeed: feedSnapshot
        });
      }
      res.json({
        ok: true,
        changed: isActionChange,
        presence: fullSnapshot,
        activityFeed: feedSnapshot
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/portal/presence/ping", (req, res) => {
    try {
      const body = req.body || {};
      const targetUserId = String(body.targetUserId || "").trim();
      const targetUserName = String(body.targetUserName || "Usuario").trim();
      const fromAdminName = String(body.fromAdminName || "Administrador General").trim();
      const message = String(
        body.message || "\xA1Hola! Direcci\xF3n est\xE1 revisando el avance de n\xF3mina en vivo."
      ).trim();
      const kind = body.kind === "recordatorio" || body.kind === "urgente" || body.kind === "felicitacion" ? body.kind : "saludo";
      if (!targetUserId) {
        return res.status(400).json({ ok: false, error: "targetUserId requerido" });
      }
      const nowISO = (/* @__PURE__ */ new Date()).toISOString();
      const pingPayload = {
        id: `ping_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        targetUserId,
        targetUserName,
        fromAdminName,
        message,
        kind,
        timestamp: nowISO
      };
      const feedEntry = {
        id: pingPayload.id,
        userId: "user_admin",
        userName: fromAdminName,
        userRole: "admin",
        action: `\u{1F4E2} Envi\xF3 toque en vivo a ${targetUserName}: "${message}"`,
        tab: "oficina_live",
        timestamp: nowISO
      };
      liveGlobalActivityFeed.unshift(feedEntry);
      if (liveGlobalActivityFeed.length > 60) liveGlobalActivityFeed.length = 60;
      broadcastRealtimeEvent({
        type: "admin_ping",
        ping: pingPayload,
        activityFeed: liveGlobalActivityFeed.slice(0, 50)
      });
      res.json({ ok: true, ping: pingPayload });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/notifications/test-smtp", async (req, res) => {
    try {
      const activeEmailConfig = resolveEmailConfig(req.body || {});
      const { transporter, cleanUser, cleanPass, host, port } = createSmtpTransporter(activeEmailConfig, 8e3);
      if (!cleanUser || !cleanPass) {
        return res.status(200).json({
          ok: false,
          error: "Faltan credenciales: se requiere Correo de N\xF3minas y Contrase\xF1a / Clave de aplicaci\xF3n."
        });
      }
      await transporter.verify();
      writeDatabase({
        emailConfig: activeEmailConfig,
        config: { emailServer: activeEmailConfig }
      });
      const info = await transporter.sendMail({
        from: `"${activeEmailConfig.smtpFromName || "CemenQtime N\xF3minas"}" <${cleanUser}>`,
        to: cleanUser,
        subject: "\u2713 [CemenQtime] Prueba de Conexi\xF3n Exitosa",
        text: `Hola,

Este es un mensaje de prueba para verificar que el servidor de correo est\xE1 correctamente conectado y listo para enviar alertas autom\xE1ticas de n\xF3mina.

Servidor: ${host}:${port}
Usuario: ${cleanUser}
Fecha: ${(/* @__PURE__ */ new Date()).toLocaleString()}`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
            <div style="background: #0f172a; padding: 12px 18px; border-radius: 8px; color: #a9dfd8; font-weight: bold; font-size: 14px; margin-bottom: 16px;">
              CemenQtime \xB7 Validaci\xF3n SMTP
            </div>
            <h2 style="color: #0f172a; margin-top: 0; font-size: 18px;">\u2713 Conexi\xF3n de Correo Exitosa</h2>
            <p style="color: #475569; font-size: 13px; line-height: 1.5;">
              Tu servidor de correo ha sido verificado correctamente. A partir de ahora, cuando N\xF3minas / RH disperse una lista, se enviar\xE1 autom\xE1ticamente la alerta a cada supervisor.
            </p>
            <div style="background: #f8fafc; border-left: 4px solid #a9dfd8; padding: 10px 14px; margin: 16px 0; font-size: 12px; color: #334155;">
              <strong>Servidor:</strong> ${host}:${port}<br/>
              <strong>Cuenta conectada:</strong> ${cleanUser}<br/>
              <strong>Fecha:</strong> ${(/* @__PURE__ */ new Date()).toLocaleString()}
            </div>
          </div>
        `
      });
      return res.status(200).json({
        ok: true,
        message: `Conexi\xF3n verificada con \xE9xito. Se envi\xF3 un correo de prueba a ${cleanUser}.`,
        messageId: info.messageId
      });
    } catch (err) {
      const rawMsg = String(err?.message || "");
      let friendlyError = "No se pudo autenticar con el servidor SMTP. Verifica el correo y la contrase\xF1a.";
      let requiresAppPassword = false;
      if (rawMsg.includes("Cannot find package 'nodemailer'") || err?.code === "ERR_MODULE_NOT_FOUND") {
        friendlyError = "El paquete 'nodemailer' a\xFAn no est\xE1 instalado en este servidor VPS. Para activarlo, ejecuta en la terminal de tu servidor: npm install y luego reinicia con pm2 restart all.";
      } else if (rawMsg.includes("534-5.7.9") || rawMsg.toLowerCase().includes("application-specific password required")) {
        requiresAppPassword = true;
        friendlyError = 'Google exige una "Contrase\xF1a de Aplicaci\xF3n" de 16 letras (no tu contrase\xF1a normal de Gmail). Activa la Verificaci\xF3n en 2 pasos en tu cuenta de Google y genera una Contrase\xF1a de Aplicaci\xF3n en myaccount.google.com/apppasswords.';
      } else if (rawMsg.includes("535") || rawMsg.toLowerCase().includes("username and password not accepted")) {
        requiresAppPassword = true;
        friendlyError = "Usuario o contrase\xF1a rechazados por el servidor (C\xF3digo 535). Si usas Gmail u Office 365, aseg\xFArate de colocar una Contrase\xF1a de Aplicaci\xF3n de 16 caracteres en lugar de tu contrase\xF1a habitual.";
      } else if (rawMsg) {
        friendlyError = `No se pudo conectar al servidor SMTP: ${rawMsg}`;
      }
      return res.status(200).json({
        ok: false,
        requiresAppPassword,
        error: friendlyError
      });
    }
  });
  app.post("/api/notifications/send-email", async (req, res) => {
    try {
      const {
        dispatches,
        semanaNumero,
        semanaPeriodo,
        dispersadoPor,
        emailConfig,
        portalUrl,
        limiteLiberacion,
        horasLimite,
        mensaje
      } = req.body || {};
      let smtpSuccessCount = 0;
      const deliveryResults = [];
      const requestOrigin = portalUrl || emailConfig?.portalUrl || (req.headers.origin ? String(req.headers.origin) : `${req.protocol}://${req.get("host")}`);
      const resolvedEmailConfig = resolveEmailConfig({
        ...emailConfig || {},
        ...requestOrigin && !emailConfig?.portalUrl ? { portalUrl: requestOrigin } : {}
      });
      const buttonLabel = (resolvedEmailConfig.textoBotonCorreo || "").trim() || "Ir al Sistema a Revisar y Liberar N\xF3mina";
      if (resolvedEmailConfig.smtpUser && resolvedEmailConfig.smtpPass && Array.isArray(dispatches)) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(resolvedEmailConfig, 1e4);
          for (const d of dispatches) {
            try {
              const limiteText = limiteLiberacion ? new Date(limiteLiberacion).toLocaleString("es-MX", {
                weekday: "long",
                year: "numeric",
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit"
              }) : horasLimite ? `${horasLimite} horas posteriores a este aviso` : "A la brevedad posible";
              const actionUrl = buildSupervisorPortalLink(
                resolvedEmailConfig.portalUrl || requestOrigin,
                semanaNumero,
                String(d.supervisorName || "")
              );
              const templateVars = {
                supervisor: String(d.supervisorName || ""),
                nombre: String(d.recipientName || d.supervisorName || ""),
                semana: String(semanaNumero || ""),
                periodo: String(semanaPeriodo || "").replace("|", " al "),
                dispersado_por: String(dispersadoPor || "N\xF3minas / RH"),
                fecha_limite: limiteText,
                horas_limite: String(horasLimite || 24),
                tiempo_restante: `${horasLimite || 24} horas`,
                url_portal: actionUrl
              };
              const renderedSubject = d.subject || renderServerEmailTemplate(
                resolvedEmailConfig.asuntoDispersion || "[CemenQtime] N\xF3mina Semana {semana} Lista para Validaci\xF3n \u2014 {supervisor}",
                templateVars
              );
              const renderedBodyText = renderServerEmailTemplate(
                d.customBody || resolvedEmailConfig.mensajeDispersion || `Hola {nombre},

El \xE1rea de N\xF3minas ({dispersado_por}) ha dispersado tu lista de asistencia para la Semana {semana} ({periodo}).

TIEMPO L\xCDMITE DE LIBERACI\xD3N: {fecha_limite}

Por favor ingresa al portal CemenQtime para revisar tu equipo y liberar tu n\xF3mina dentro del plazo establecido.`,
                templateVars
              );
              const attachments = d.attachmentBase64 && d.attachmentFilename ? [
                {
                  filename: String(d.attachmentFilename),
                  content: Buffer.from(String(d.attachmentBase64), "base64"),
                  contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                }
              ] : void 0;
              await transporter.sendMail({
                from: `"${resolvedEmailConfig.smtpFromName || "CemenQtime N\xF3minas"}" <${cleanUser}>`,
                to: d.recipientEmail,
                subject: renderedSubject,
                attachments,
                text: renderedBodyText + (mensaje ? `

Nota adicional: ${mensaje}` : "") + `

\u{1F449} ${buttonLabel}:
${actionUrl}

Atentamente,
Recursos Humanos / N\xF3minas`,
                html: `
                  <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
                    <div style="background: #171821; padding: 18px 24px; color: #ffffff;">
                      <div style="color: #a9dfd8; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime \xB7 Notificaci\xF3n de N\xF3mina</div>
                      <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">N\xF3mina Semana ${semanaNumero} Lista para Revisi\xF3n</h2>
                      <div style="color: #94a3b8; font-size: 12px; margin-top: 4px;">Per\xEDodo: ${templateVars.periodo} \xB7 Lista: ${d.supervisorName}</div>
                    </div>
                    <div style="padding: 24px;">
                      <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6; margin-top: 0;">${renderedBodyText}</div>
                      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #20aef3; border-radius: 8px; padding: 14px 16px; margin: 18px 0;">
                        <div style="color: #0369a1; font-weight: bold; font-size: 12px; text-transform: uppercase; margin-bottom: 4px;">\u23F3 Tiempo L\xEDmite para Liberar:</div>
                        <div style="color: #0f172a; font-size: 14px; font-weight: bold;">${limiteText}</div>
                        ${horasLimite ? `<div style="color: #64748b; font-size: 11px; margin-top: 2px;">(Plazo configurado de ${horasLimite} horas)</div>` : ""}
                      </div>
                      ${d.attachmentFilename ? `<div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 8px; padding: 10px 14px; margin-bottom: 16px; font-size: 12px; color: #0f766e;">
                              \u{1F4CE} <strong>Archivo Excel Adjunto:</strong> ${d.attachmentFilename}
                            </div>` : ""}
                      ${mensaje ? `<div style="background: #fffbeb; border: 1px solid #fef3c7; border-radius: 8px; padding: 12px 14px; margin-bottom: 18px; font-size: 12px; color: #92400e;">
                              <strong>Instrucci\xF3n de N\xF3minas:</strong> ${mensaje}
                            </div>` : ""}
                      <div style="text-align: center; margin: 24px 0 20px 0;">
                        <a href="${actionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #0f172a; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.18);">
                          ${buttonLabel} &rarr;
                        </a>
                        <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                          \xBFNo puedes hacer clic en el bot\xF3n? Abre directamente este enlace:<br/>
                          <a href="${actionUrl}" style="color: #0284c7; word-break: break-all;">${actionUrl}</a>
                        </div>
                      </div>
                      <p style="color: #64748b; font-size: 12px; line-height: 1.4; margin-bottom: 0;">
                        Ingresa a tu cuenta de supervisor en el sistema para autorizar tiempos extras, agregar formatos de checada sin gafete y liberar la lista a tiempo.
                      </p>
                    </div>
                  </div>
                `
              });
              smtpSuccessCount++;
              deliveryResults.push({ email: d.recipientEmail, ok: true });
            } catch (singleErr) {
              deliveryResults.push({ email: d.recipientEmail, ok: false, info: singleErr.message });
            }
          }
        } catch (_smtpInitErr) {
        }
      }
      const current = readDatabase();
      const prevLogs = Array.isArray(current.emailLogs) ? current.emailLogs : [];
      const sanitizedDispatches = Array.isArray(dispatches) ? dispatches.map(({ attachmentBase64: _b64, ...rest }) => rest) : [];
      const newEntry = {
        id: `mail_${Date.now()}`,
        semanaNumero,
        semanaPeriodo,
        dispersadoPor,
        dispatches: sanitizedDispatches,
        smtpSuccessCount,
        deliveryResults,
        sentAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const updatedDb = writeDatabase({
        emailLogs: [newEntry, ...prevLogs].slice(0, 200)
      });
      broadcastRealtimeEvent({
        type: "notification_dispatched",
        actorName: dispersadoPor,
        summary: `Nueva n\xF3mina enviada por correo (Semana ${semanaNumero})`,
        state: {
          dispersals: updatedDb.dispersals,
          notifications: updatedDb.notifications,
          releases: updatedDb.releases
        }
      });
      res.json({
        ok: true,
        sentCount: sanitizedDispatches.length,
        smtpSentCount: smtpSuccessCount,
        smtpConfigured: Boolean(resolvedEmailConfig.smtpUser && resolvedEmailConfig.smtpPass),
        deliveryResults,
        timestamp: newEntry.sentAt
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/notifications/check-expiring", async (req, res) => {
    try {
      const { forceTest, emailConfig } = req.body || {};
      const result = await checkAndSendExpiringReminders({
        forceTest: Boolean(forceTest),
        overrideEmailConfig: emailConfig
      });
      const db = readDatabase();
      if (result.remindersSent > 0) {
        broadcastRealtimeEvent({
          type: "expiring_reminder",
          summary: `Se enviaron ${result.remindersSent} alerta(s) por vencimiento pr\xF3ximo de n\xF3mina`,
          state: {
            dispersals: db.dispersals,
            notifications: db.notifications
          }
        });
      }
      res.json({
        ok: true,
        ...result,
        dispersals: db.dispersals,
        notifications: db.notifications
      });
    } catch (err) {
      res.status(200).json({
        ok: false,
        error: err?.message || "Error al procesar recordatorios de vencimiento"
      });
    }
  });
  setInterval(() => {
    checkAndSendExpiringReminders().then((result) => {
      if (result.remindersSent > 0) {
        const db = readDatabase();
        broadcastRealtimeEvent({
          type: "expiring_reminder",
          summary: `Se enviaron ${result.remindersSent} alerta(s) autom\xE1ticas por vencimiento pr\xF3ximo`,
          state: {
            dispersals: db.dispersals,
            notifications: db.notifications
          }
        });
      }
    }).catch(() => {
    });
  }, 6e4);
  app.post("/api/notifications/cancel-email", async (req, res) => {
    try {
      const { semanaNumero, canceladoPor, targetSupervisors, motivo } = req.body || {};
      const current = readDatabase();
      const prevLogs = Array.isArray(current.emailLogs) ? current.emailLogs : [];
      const cancelEntry = {
        id: `mail_cancel_${Date.now()}`,
        type: "cancellation",
        semanaNumero,
        canceladoPor,
        targetSupervisors,
        motivo,
        cancelledAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const updatedDb = writeDatabase({
        emailLogs: [cancelEntry, ...prevLogs].slice(0, 200)
      });
      broadcastRealtimeEvent({
        type: "dispersal_cancelled",
        actorName: canceladoPor,
        summary: `Dispersi\xF3n de Semana ${semanaNumero} cancelada`,
        state: {
          dispersals: updatedDb.dispersals,
          notifications: updatedDb.notifications,
          releases: updatedDb.releases
        }
      });
      res.json({ ok: true, timestamp: cancelEntry.cancelledAt });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  const passwordResetTokens = /* @__PURE__ */ new Map();
  app.post("/api/auth/recover-password", async (req, res) => {
    try {
      const { identifier, users: clientUsers } = req.body || {};
      const cleanId = String(identifier || "").trim().toLowerCase();
      if (!cleanId) {
        return res.status(200).json({
          ok: false,
          error: "Por favor ingresa tu correo electr\xF3nico, usuario o n\xFAmero de empleado."
        });
      }
      const db = readDatabase();
      const allUsers = Array.isArray(db.users) && db.users.length > 0 ? db.users : Array.isArray(clientUsers) && clientUsers.length > 0 ? clientUsers : [];
      const cleanIdNumeric = cleanId.replace(/^0+/, "");
      const matchedUser = allUsers.find((u) => {
        if (!u || u.active === false) return false;
        const emailMatch = String(u.email || "").trim().toLowerCase() === cleanId;
        const usernameMatch = String(u.username || "").trim().toLowerCase() === cleanId;
        const empIdRaw = String(u.employeeId || "").trim().toLowerCase();
        const empIdMatch = Boolean(empIdRaw) && (empIdRaw === cleanId || Boolean(cleanIdNumeric) && empIdRaw.replace(/^0+/, "") === cleanIdNumeric);
        return emailMatch || usernameMatch || empIdMatch;
      });
      if (!matchedUser) {
        return res.status(200).json({
          ok: false,
          error: "No se encontr\xF3 ning\xFAn usuario activo con ese correo, usuario o n\xFAmero de empleado."
        });
      }
      const targetEmail = String(matchedUser.email || "").trim();
      const verificationCode = String(crypto.randomInt(1e5, 1e6));
      const expiresAt = Date.now() + 10 * 60 * 1e3;
      passwordResetTokens.set(String(matchedUser.id), {
        code: verificationCode,
        userId: String(matchedUser.id),
        userEmail: targetEmail,
        expiresAt,
        attempts: 0
      });
      const emailCfg = resolveEmailConfig();
      const hasSmtpConfigured = Boolean(emailCfg.smtpUser && emailCfg.smtpPass);
      let emailSent = false;
      let smtpErrorMsg = "";
      if (hasSmtpConfigured && targetEmail.includes("@")) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8e3);
          await transporter.sendMail({
            from: `"${emailCfg.smtpFromName || "CemenQtime N\xF3minas"}" <${cleanUser}>`,
            to: targetEmail,
            subject: `\u{1F510} [CemenQtime] C\xF3digo de Recuperaci\xF3n de Contrase\xF1a \u2014 ${matchedUser.name}`,
            text: `Hola ${matchedUser.name},

Recibimos una solicitud para recuperar tu contrase\xF1a de acceso al portal CemenQtime.

C\xF3digo de verificaci\xF3n: ${verificationCode}
Vigencia: 10 minutos
Usuario: ${matchedUser.username || matchedUser.email}
${matchedUser.employeeId ? `No. de Empleado: #${matchedUser.employeeId}
` : ""}
Ingresa este c\xF3digo de 6 d\xEDgitos en la pantalla de recuperaci\xF3n del sistema para establecer tu nueva contrase\xF1a.

Atentamente,
CemenQtime \xB7 Recursos Humanos y N\xF3minas`,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden;">
                <div style="background: #171821; padding: 18px 24px; color: #ffffff;">
                  <div style="color: #a9dfd8; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime \xB7 Seguridad de Cuenta</div>
                  <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">\u{1F510} Recuperaci\xF3n de Contrase\xF1a</h2>
                </div>
                <div style="padding: 24px; color: #334155; font-size: 14px; line-height: 1.6;">
                  <p style="margin-top: 0;">Hola <strong>${String(matchedUser.name || "").replace(/[<>&"]/g, "")}</strong>,</p>
                  <p>Recibimos una solicitud para restablecer tu contrase\xF1a de acceso al sistema <strong>CemenQtime</strong>. Utiliza el siguiente c\xF3digo de verificaci\xF3n de 6 d\xEDgitos (v\xE1lido por 10 minutos):</p>
                  <div style="background: #f8fafc; border: 2px dashed #0f172a; border-radius: 12px; padding: 16px; text-align: center; margin: 20px 0;">
                    <div style="font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: bold; letter-spacing: 1px;">C\xF3digo de Verificaci\xF3n</div>
                    <div style="font-size: 28px; font-family: monospace; font-weight: 900; letter-spacing: 6px; color: #0f172a; margin-top: 6px;">${verificationCode}</div>
                  </div>
                  <div style="background: #f1f5f9; border-radius: 8px; padding: 12px 14px; font-size: 12px; color: #475569;">
                    <strong>Datos de tu cuenta:</strong><br/>
                    Usuario: <strong>${String(matchedUser.username || matchedUser.email || "").replace(/[<>&"]/g, "")}</strong><br/>
                    Correo registrado: <strong>${targetEmail.replace(/[<>&"]/g, "")}</strong>
                    ${matchedUser.employeeId ? `<br/>No. de Empleado: <strong>#${String(matchedUser.employeeId).replace(/[<>&"]/g, "")}</strong>` : ""}
                  </div>
                  <p style="font-size: 12px; color: #64748b; margin-top: 18px; margin-bottom: 0;">
                    Si t\xFA no solicitaste este cambio, puedes ignorar este mensaje.
                  </p>
                </div>
              </div>
            `
          });
          emailSent = true;
        } catch (err) {
          smtpErrorMsg = String(err?.message || "");
        }
      }
      return res.status(200).json({
        ok: true,
        emailSent,
        userId: matchedUser.id,
        userName: matchedUser.name,
        userEmail: targetEmail,
        // Nunca exponer fallbackCode si el servidor SMTP está configurado (evita secuestro si SMTP falla)
        ...!hasSmtpConfigured && !emailSent ? { fallbackCode: verificationCode } : {},
        smtpErrorMsg: smtpErrorMsg || void 0
      });
    } catch (err) {
      return res.status(200).json({
        ok: false,
        error: err?.message || "Error al procesar la solicitud de recuperaci\xF3n."
      });
    }
  });
  app.post("/api/auth/verify-reset-password", (req, res) => {
    try {
      const { userId, code, newPassword, users: clientUsers } = req.body || {};
      const cleanUserId = String(userId || "").trim();
      const cleanCode = String(code || "").trim();
      const cleanPass = String(newPassword || "").trim();
      if (!cleanUserId || !cleanCode || cleanPass.length < 4) {
        return res.status(200).json({
          ok: false,
          error: "Datos incompletos o contrase\xF1a menor a 4 caracteres."
        });
      }
      const tokenEntry = passwordResetTokens.get(cleanUserId);
      if (!tokenEntry) {
        return res.status(200).json({
          ok: false,
          error: "No existe una solicitud activa de recuperaci\xF3n o ya fue utilizada. Solicita un nuevo c\xF3digo."
        });
      }
      if (Date.now() > tokenEntry.expiresAt) {
        passwordResetTokens.delete(cleanUserId);
        return res.status(200).json({
          ok: false,
          error: "El c\xF3digo de verificaci\xF3n ha expirado (vigencia de 10 minutos). Solicita uno nuevo."
        });
      }
      if (tokenEntry.code !== cleanCode) {
        tokenEntry.attempts += 1;
        if (tokenEntry.attempts >= 5) {
          passwordResetTokens.delete(cleanUserId);
          return res.status(200).json({
            ok: false,
            error: "Demasiados intentos fallidos. Solicita un nuevo c\xF3digo de verificaci\xF3n."
          });
        }
        return res.status(200).json({
          ok: false,
          error: `El c\xF3digo de verificaci\xF3n ingresado no es v\xE1lido (intento ${tokenEntry.attempts}/5).`
        });
      }
      passwordResetTokens.delete(cleanUserId);
      const db = readDatabase();
      const baseUsers = Array.isArray(db.users) && db.users.length > 0 ? db.users : Array.isArray(clientUsers) ? clientUsers : [];
      if (baseUsers.length > 0) {
        const updatedUsers = baseUsers.map(
          (u) => String(u?.id) === cleanUserId ? { ...u, password: cleanPass } : u
        );
        writeDatabase({ users: updatedUsers });
      }
      return res.status(200).json({
        ok: true,
        userId: cleanUserId
      });
    } catch (err) {
      return res.status(200).json({
        ok: false,
        error: err?.message || "Error al verificar el c\xF3digo y restablecer la contrase\xF1a."
      });
    }
  });
  const fieldCheckinTokens = /* @__PURE__ */ new Map();
  const cleanupExpiredFieldTokens = () => {
    const now = Date.now();
    for (const [k, v] of fieldCheckinTokens.entries()) {
      if (new Date(v.expiresAt).getTime() < now) {
        fieldCheckinTokens.delete(k);
      }
    }
  };
  app.post("/api/field-checkin/token", (req, res) => {
    try {
      cleanupExpiredFieldTokens();
      const body = req.body || {};
      const employeeId = String(body.employeeId || "").trim();
      const employeeName = String(body.employeeName || "").trim();
      const supervisor = String(body.supervisor || "PROMOTORES CAMPO").trim();
      const puesto = body.puesto ? String(body.puesto).trim() : void 0;
      const tipo = body.tipo === "salida" ? "salida" : "entrada";
      if (!employeeName) {
        return res.status(400).json({ ok: false, error: "Nombre del promotor requerido." });
      }
      const token = crypto.randomBytes(12).toString("hex");
      const now = Date.now();
      const session = {
        token,
        employeeId: employeeId || "00000",
        employeeName,
        supervisor,
        puesto,
        tipo,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 60 * 1e3).toISOString(),
        // 30 min para demo/campo
        used: false
      };
      fieldCheckinTokens.set(token, session);
      return res.json({ ok: true, session });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || "Error al generar token." });
    }
  });
  app.get("/api/field-checkin/token/:token", (req, res) => {
    cleanupExpiredFieldTokens();
    const token = String(req.params.token || "").trim();
    const session = fieldCheckinTokens.get(token);
    if (!session) {
      return res.status(404).json({
        ok: false,
        error: "Este enlace de checada expir\xF3 o no es v\xE1lido. Solicita uno nuevo en WhatsApp."
      });
    }
    return res.json({ ok: true, session });
  });
  app.get("/api/field-checkin/records", (_req, res) => {
    const db = readDatabase();
    const records = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
    return res.json({ ok: true, records });
  });
  app.post("/api/field-checkin/submit", (req, res) => {
    try {
      cleanupExpiredFieldTokens();
      const body = req.body || {};
      const token = body.token ? String(body.token).trim() : "";
      const source = body.source === "whatsapp_simulator" ? "whatsapp_simulator" : "whatsapp_mobile";
      let employeeId = String(body.employeeId || "").trim();
      let employeeName = String(body.employeeName || "").trim();
      let supervisor = String(body.supervisor || "PROMOTORES CAMPO").trim();
      let puesto = body.puesto ? String(body.puesto).trim() : void 0;
      let tipo = body.tipo === "salida" ? "salida" : "entrada";
      if (source === "whatsapp_mobile") {
        const session = fieldCheckinTokens.get(token);
        if (!session) {
          return res.status(404).json({
            ok: false,
            error: "El enlace expir\xF3 o no es v\xE1lido. Solicita un nuevo enlace en WhatsApp."
          });
        }
        if (session.used) {
          return res.status(409).json({
            ok: false,
            error: "Este enlace ya fue utilizado para registrar una checada."
          });
        }
        employeeId = session.employeeId;
        employeeName = session.employeeName;
        supervisor = session.supervisor;
        puesto = session.puesto;
        tipo = session.tipo;
        session.used = true;
        fieldCheckinTokens.set(token, session);
      }
      if (!employeeName) {
        return res.status(400).json({ ok: false, error: "Falta el nombre del promotor." });
      }
      const now = /* @__PURE__ */ new Date();
      const isoDate = typeof body.isoDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.isoDate) ? body.isoDate : now.toISOString().slice(0, 10);
      const hora = typeof body.hora === "string" && /^\d{2}:\d{2}$/.test(body.hora) ? body.hora : `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const record = {
        id: `fc_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        token: token || void 0,
        employeeId: employeeId || "00000",
        employeeName,
        supervisor,
        puesto,
        tipo,
        timestamp: now.toISOString(),
        isoDate,
        hora,
        latitude: typeof body.latitude === "number" && Number.isFinite(body.latitude) ? body.latitude : null,
        longitude: typeof body.longitude === "number" && Number.isFinite(body.longitude) ? body.longitude : null,
        accuracyMeters: typeof body.accuracyMeters === "number" && Number.isFinite(body.accuracyMeters) ? Math.round(body.accuracyMeters) : null,
        puntoVenta: String(body.puntoVenta || "Punto de Venta en Campo").trim(),
        notas: body.notas ? String(body.notas).trim() : void 0,
        photoBase64: typeof body.photoBase64 === "string" && body.photoBase64.startsWith("data:image/") ? body.photoBase64 : void 0,
        source,
        injectedToPayroll: false
      };
      const db = readDatabase();
      const prev = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
      const next = [record, ...prev].slice(0, 200);
      writeDatabase({ fieldCheckins: next });
      broadcastRealtimeEvent({
        type: "field_checkin_update",
        records: next,
        latestRecord: record
      });
      return res.json({ ok: true, record, records: next });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || "Error al registrar checada." });
    }
  });
  app.post("/api/field-checkin/records/:id/mark-injected", (req, res) => {
    const id = String(req.params.id || "").trim();
    const db = readDatabase();
    const prev = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
    const next = prev.map((r) => r?.id === id ? { ...r, injectedToPayroll: true } : r);
    writeDatabase({ fieldCheckins: next });
    broadcastRealtimeEvent({ type: "field_checkin_update", records: next });
    return res.json({ ok: true, records: next });
  });
  app.delete("/api/field-checkin/records/:id", (req, res) => {
    const id = String(req.params.id || "").trim();
    const db = readDatabase();
    const prev = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
    const next = prev.filter((r) => r?.id !== id);
    writeDatabase({ fieldCheckins: next });
    broadcastRealtimeEvent({ type: "field_checkin_update", records: next });
    return res.json({ ok: true, records: next });
  });
  app.delete("/api/field-checkin/records", (_req, res) => {
    writeDatabase({ fieldCheckins: [] });
    broadcastRealtimeEvent({ type: "field_checkin_update", records: [] });
    return res.json({ ok: true, records: [] });
  });
  const MAX_STORED_BIOMETRIC_PUNCHES = 5e4;
  function readBiometricHub() {
    ensureDataDir();
    const candidates = [BIOMETRIC_HUB_FILE, PERSISTENT_BACKUP_BIOMETRIC_FILE];
    for (const filePath of candidates) {
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, "utf-8");
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            return {
              devices: Array.isArray(parsed.devices) ? parsed.devices : [],
              punches: Array.isArray(parsed.punches) ? parsed.punches : [],
              agentToken: typeof parsed.agentToken === "string" && parsed.agentToken.length >= 16 ? parsed.agentToken : crypto.randomBytes(24).toString("hex"),
              updatedAt: parsed.updatedAt || (/* @__PURE__ */ new Date()).toISOString()
            };
          }
        }
      } catch (err) {
        console.warn(`[BiometricHub] No se pudo leer ${filePath}:`, err);
      }
    }
    const fresh = {
      devices: [],
      punches: [],
      agentToken: crypto.randomBytes(24).toString("hex"),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    writeBiometricHub(fresh);
    return fresh;
  }
  function writeBiometricHub(store) {
    ensureDataDir();
    store.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    const payload = JSON.stringify(store);
    const tmp = `${BIOMETRIC_HUB_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, payload, "utf-8");
    fs.renameSync(tmp, BIOMETRIC_HUB_FILE);
    try {
      fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
      const bakTmp = `${PERSISTENT_BACKUP_BIOMETRIC_FILE}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(bakTmp, payload, "utf-8");
      fs.renameSync(bakTmp, PERSISTENT_BACKUP_BIOMETRIC_FILE);
    } catch {
    }
  }
  function upsertBiometricPunches(store, incoming) {
    if (!incoming.length) return 0;
    const existingIds = new Set(store.punches.map((p) => p.id));
    let added = 0;
    for (const p of incoming) {
      if (!p.id || existingIds.has(p.id)) continue;
      existingIds.add(p.id);
      store.punches.push(p);
      added += 1;
    }
    if (added > 0) {
      store.punches.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      if (store.punches.length > MAX_STORED_BIOMETRIC_PUNCHES) {
        store.punches = store.punches.slice(0, MAX_STORED_BIOMETRIC_PUNCHES);
      }
    }
    return added;
  }
  function touchOrRegisterAdmsDevice(store, sn, addedPunches = 0) {
    const cleanSn = sn.trim().toUpperCase();
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    let dev = store.devices.find(
      (d) => d.serialNumber && d.serialNumber.trim().toUpperCase() === cleanSn
    );
    if (!dev) {
      dev = {
        id: `zk_adms_${cleanSn}`,
        name: `ZKTeco ADMS (${cleanSn})`,
        location: "Detectado autom\xE1ticamente",
        model: "MB360ID",
        connectionMode: "adms",
        serialNumber: cleanSn,
        active: true,
        lastSeenAt: nowIso,
        lastSyncAt: addedPunches > 0 ? nowIso : void 0,
        lastSyncCount: addedPunches > 0 ? addedPunches : 0,
        totalPunchesReceived: addedPunches,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      store.devices.push(dev);
    } else {
      dev.lastSeenAt = nowIso;
      dev.lastError = void 0;
      if (addedPunches > 0) {
        dev.lastSyncAt = nowIso;
        dev.lastSyncCount = addedPunches;
        dev.totalPunchesReceived = (dev.totalPunchesReceived || 0) + addedPunches;
      }
      dev.updatedAt = nowIso;
    }
    return dev;
  }
  app.get("/iclock/cdata", (req, res) => {
    const sn = String(req.query.SN || req.query.sn || "").trim();
    if (sn) {
      const store = readBiometricHub();
      touchOrRegisterAdmsDevice(store, sn, 0);
      writeBiometricHub(store);
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send(
      [
        `GET OPTION FROM: ${sn}`,
        "ATTLOGStamp=0",
        "OPERLOGStamp=9999",
        "ATTPHOTOStamp=None",
        "ErrorDelay=30",
        "Delay=10",
        "TransTimes=00:00;14:05",
        "TransInterval=1",
        "TransFlag=1111000000",
        "TimeZone=-6",
        "Realtime=1",
        "Encrypt=0",
        ""
      ].join("\n")
    );
  });
  app.post(
    "/iclock/cdata",
    express.text({ type: "*/*", limit: "10mb" }),
    (req, res) => {
      const sn = String(req.query.SN || req.query.sn || "").trim();
      const table = String(req.query.table || "").trim().toUpperCase();
      const rawBody = typeof req.body === "string" ? req.body : "";
      const store = readBiometricHub();
      let added = 0;
      if (table === "ATTLOG" || !table && rawBody.includes("	")) {
        const dev = sn ? touchOrRegisterAdmsDevice(store, sn, 0) : void 0;
        const parsed = parseAdmsAttlogBody(rawBody, {
          deviceSn: sn || void 0,
          deviceId: dev?.id,
          deviceName: dev?.name || (sn ? `ZKTeco ${sn}` : "ZKTeco ADMS")
        });
        added = upsertBiometricPunches(store, parsed);
        if (sn) {
          touchOrRegisterAdmsDevice(store, sn, added);
        }
        writeBiometricHub(store);
        console.log(
          `[ADMS] SN=${sn || "N/A"} table=${table || "ATTLOG"} le\xEDdas=${parsed.length} nuevas=${added}`
        );
      } else if (sn) {
        touchOrRegisterAdmsDevice(store, sn, 0);
        writeBiometricHub(store);
      }
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.send(`OK: ${added}
`);
    }
  );
  app.get("/iclock/getrequest", (req, res) => {
    const sn = String(req.query.SN || req.query.sn || "").trim();
    if (sn) {
      const store = readBiometricHub();
      touchOrRegisterAdmsDevice(store, sn, 0);
      writeBiometricHub(store);
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send("OK\n");
  });
  app.post("/iclock/devicecmd", express.text({ type: "*/*", limit: "2mb" }), (_req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send("OK\n");
  });
  app.get("/api/biometric/status", (_req, res) => {
    const store = readBiometricHub();
    const totalPunches = store.punches.length;
    const minDate = totalPunches > 0 ? store.punches[totalPunches - 1].date : "";
    const maxDate = totalPunches > 0 ? store.punches[0].date : "";
    return res.json({
      ok: true,
      devices: store.devices,
      agentToken: store.agentToken,
      totalPunches,
      lastPunchAt: totalPunches > 0 ? store.punches[0].timestamp : void 0,
      dateRange: totalPunches > 0 ? { minDate, maxDate } : null,
      recentPunches: store.punches.slice(0, 60)
    });
  });
  app.post("/api/biometric/devices", (req, res) => {
    const body = req.body || {};
    const name = String(body.name || "").trim();
    if (!name) {
      return res.status(400).json({ ok: false, error: "El nombre del checador es obligatorio." });
    }
    const store = readBiometricHub();
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const id = String(body.id || "").trim() || `zk_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
    const idx = store.devices.findIndex((d) => d.id === id);
    const device = {
      ...idx !== -1 ? store.devices[idx] : {},
      id,
      name,
      location: String(body.location || "").trim() || "Planta Principal",
      model: body.model || "K40",
      connectionMode: body.connectionMode || "adms",
      serialNumber: String(body.serialNumber || "").trim().toUpperCase() || void 0,
      ip: String(body.ip || "").trim() || void 0,
      port: Number(body.port) > 0 ? Number(body.port) : 4370,
      commKey: Number.isFinite(Number(body.commKey)) ? Number(body.commKey) : 0,
      active: body.active !== false,
      createdAt: idx !== -1 ? store.devices[idx].createdAt : nowIso,
      updatedAt: nowIso
    };
    if (idx !== -1) {
      store.devices[idx] = device;
    } else {
      store.devices.push(device);
    }
    writeBiometricHub(store);
    return res.json({ ok: true, device, devices: store.devices });
  });
  app.delete("/api/biometric/devices/:id", (req, res) => {
    const store = readBiometricHub();
    store.devices = store.devices.filter((d) => d.id !== req.params.id);
    writeBiometricHub(store);
    return res.json({ ok: true, devices: store.devices });
  });
  app.post("/api/biometric/devices/:id/test", async (req, res) => {
    const store = readBiometricHub();
    const dev = store.devices.find((d) => d.id === req.params.id);
    if (!dev) {
      return res.status(404).json({ ok: false, error: "Checador no encontrado." });
    }
    if (!dev.ip) {
      return res.status(400).json({ ok: false, error: "Este checador no tiene IP configurada." });
    }
    const result = await testZKTecoTcpConnection({
      ip: dev.ip,
      port: dev.port || 4370,
      commKey: dev.commKey || 0,
      timeoutMs: 8e3
    });
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (result.ok) {
      dev.lastSeenAt = nowIso;
      dev.lastError = void 0;
    } else {
      dev.lastError = result.message;
    }
    dev.updatedAt = nowIso;
    writeBiometricHub(store);
    return res.json({ ...result, device: dev });
  });
  app.post("/api/biometric/devices/:id/sync", async (req, res) => {
    const store = readBiometricHub();
    const dev = store.devices.find((d) => d.id === req.params.id);
    if (!dev) {
      return res.status(404).json({ ok: false, error: "Checador no encontrado." });
    }
    if (!dev.ip) {
      return res.status(400).json({ ok: false, error: "Configura la IP y puerto del checador." });
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    try {
      const logs = await fetchZKTecoAttendanceLogs({
        ip: dev.ip,
        port: dev.port || 4370,
        commKey: dev.commKey || 0,
        timeoutMs: 15e3,
        deviceId: dev.id,
        deviceName: dev.name,
        deviceSn: dev.serialNumber,
        source: "tcp_direct"
      });
      const added = upsertBiometricPunches(store, logs);
      dev.lastSeenAt = nowIso;
      dev.lastSyncAt = nowIso;
      dev.lastSyncCount = added;
      dev.lastError = void 0;
      dev.totalPunchesReceived = (dev.totalPunchesReceived || 0) + added;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.json({
        ok: true,
        readCount: logs.length,
        addedCount: added,
        device: dev
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error descargando checadas por TCP.";
      dev.lastError = msg;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.status(502).json({ ok: false, error: msg, device: dev });
    }
  });
  app.post("/api/biometric/push", (req, res) => {
    const store = readBiometricHub();
    const incomingToken = String(req.headers["x-agent-token"] || req.body?.token || "").trim();
    if (!incomingToken || incomingToken !== store.agentToken) {
      return res.status(401).json({ ok: false, error: "Token de agente inv\xE1lido." });
    }
    const body = req.body || {};
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const devId = String(body.deviceId || "").trim();
    const devIp = String(body.ip || "").trim();
    const devName = String(body.deviceName || "").trim() || `Reloj LAN (${devIp || "local"})`;
    let dev = store.devices.find(
      (d) => devId && d.id === devId || devIp && d.ip === devIp && d.connectionMode === "local_agent"
    );
    if (body.error) {
      if (dev) {
        dev.lastError = String(body.error);
        dev.updatedAt = nowIso;
        writeBiometricHub(store);
      }
      return res.json({ ok: true, added: 0 });
    }
    const rawList = Array.isArray(body.punches) ? body.punches : [];
    const normalized = [];
    for (const item of rawList) {
      const empId = normalizeBiometricEmpId(item?.employeeId);
      const date = String(item?.date || "").trim();
      const time = String(item?.time || "").trim();
      if (!empId || !date || !time) continue;
      normalized.push({
        id: makeBiometricPunchId(empId, date, time),
        employeeId: empId,
        date,
        time,
        timestamp: String(item?.timestamp || `${date} ${time}:00`),
        punchState: String(item?.punchState ?? "0"),
        verifyMode: item?.verifyMode ? String(item.verifyMode) : void 0,
        deviceId: dev?.id || devId || void 0,
        deviceName: dev?.name || devName,
        source: "local_agent",
        receivedAt: nowIso
      });
    }
    const added = upsertBiometricPunches(store, normalized);
    if (dev) {
      dev.lastSeenAt = nowIso;
      dev.lastSyncAt = nowIso;
      dev.lastSyncCount = added;
      dev.lastError = void 0;
      dev.totalPunchesReceived = (dev.totalPunchesReceived || 0) + added;
      dev.updatedAt = nowIso;
    }
    writeBiometricHub(store);
    return res.json({ ok: true, received: normalized.length, added });
  });
  app.get("/api/biometric/events", (req, res) => {
    const startDate = String(req.query.startDate || "").trim() || void 0;
    const endDate = String(req.query.endDate || "").trim() || void 0;
    const store = readBiometricHub();
    const converted = convertBiometricPunchesToEventsDB(store.punches, { startDate, endDate });
    return res.json({
      ok: true,
      ...converted,
      totalStoredPunches: store.punches.length
    });
  });
  app.get("/api/biometric/punches", (req, res) => {
    const startDate = String(req.query.startDate || "").trim();
    const endDate = String(req.query.endDate || "").trim();
    const rawEmp = String(req.query.employeeId || "").trim();
    const normEmp = rawEmp ? normalizeBiometricEmpId(rawEmp) : "";
    const store = readBiometricHub();
    const filtered = store.punches.filter((p) => {
      if (startDate && p.date < startDate) return false;
      if (endDate && p.date > endDate) return false;
      if (normEmp && p.employeeId !== normEmp) return false;
      return true;
    });
    return res.json({
      ok: true,
      punches: filtered.slice(0, 5e3),
      totalMatched: filtered.length,
      totalStored: store.punches.length
    });
  });
  app.get("/api/biometric/agent-devices", (req, res) => {
    const store = readBiometricHub();
    const incomingToken = String(req.headers["x-agent-token"] || req.query.token || "").trim();
    if (!incomingToken || incomingToken !== store.agentToken) {
      return res.status(401).json({ ok: false, error: "Token de agente inv\xE1lido." });
    }
    const devices = store.devices.filter((d) => d.connectionMode === "local_agent" && d.active !== false && d.ip).map((d) => ({
      id: d.id,
      name: d.name,
      ip: String(d.ip || "").trim(),
      port: Number(d.port) > 0 ? Number(d.port) : 4370,
      commKey: Number.isFinite(Number(d.commKey)) ? Number(d.commKey) : 0
    }));
    return res.json({ ok: true, devices });
  });
  app.get("/api/biometric/agent-download", (req, res) => {
    const store = readBiometricHub();
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https");
    const host = String(req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000");
    const serverUrl = `${proto}://${host}`;
    const lanDevices = store.devices.filter((d) => d.connectionMode === "local_agent" && d.active && d.ip).map((d) => ({
      id: d.id,
      name: d.name,
      ip: d.ip || "",
      port: d.port || 4370,
      commKey: d.commKey || 0
    }));
    const script = generateLocalSyncAgentScript({
      serverUrl,
      agentToken: store.agentToken,
      devices: lanDevices.length > 0 ? lanDevices : [
        {
          id: "zk_lan_ejemplo",
          name: "Ejemplo K40 Red Local (Edita esta IP)",
          ip: "192.168.1.201",
          port: 4370,
          commKey: 0
        }
      ],
      intervalMinutes: 10
    });
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="cemenqtime-zk-agent.mjs"');
    return res.send(script);
  });
  function normalizeWaPhoneKey(rawPhone) {
    const digits = String(rawPhone || "").replace(/\D/g, "");
    return digits.length > 10 ? digits.slice(-10) : digits;
  }
  function maskSecretToken(token) {
    if (!token) return "";
    if (token.length <= 12) return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
    return `${token.slice(0, 6)}\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022${token.slice(-6)}`;
  }
  function readWhatsAppBotConfig() {
    ensureDataDir();
    const candidates = [WHATSAPP_BOT_FILE, PERSISTENT_BACKUP_WHATSAPP_FILE];
    for (const fp of candidates) {
      try {
        if (fs.existsSync(fp)) {
          const parsed = JSON.parse(fs.readFileSync(fp, "utf-8"));
          if (parsed && typeof parsed === "object") {
            return {
              enabled: Boolean(parsed.enabled),
              phoneNumberId: String(parsed.phoneNumberId || "").trim(),
              accessToken: String(parsed.accessToken || "").trim(),
              verifyToken: String(parsed.verifyToken || "").trim() || `cemenqtime_wa_${crypto.randomBytes(6).toString("hex")}`,
              portalUrl: String(parsed.portalUrl || "").trim(),
              phoneBindings: parsed.phoneBindings && typeof parsed.phoneBindings === "object" ? parsed.phoneBindings : {},
              recentLogs: Array.isArray(parsed.recentLogs) ? parsed.recentLogs.slice(0, 40) : [],
              updatedAt: parsed.updatedAt || (/* @__PURE__ */ new Date()).toISOString()
            };
          }
        }
      } catch (err) {
        console.warn(`[WhatsAppBot] No se pudo leer ${fp}:`, err);
      }
    }
    const fresh = {
      enabled: false,
      phoneNumberId: "",
      accessToken: "",
      verifyToken: `cemenqtime_wa_${crypto.randomBytes(6).toString("hex")}`,
      portalUrl: "",
      phoneBindings: {},
      recentLogs: [],
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    writeWhatsAppBotConfig(fresh);
    return fresh;
  }
  function writeWhatsAppBotConfig(cfg) {
    ensureDataDir();
    cfg.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    cfg.recentLogs = (cfg.recentLogs || []).slice(0, 40);
    const payload = JSON.stringify(cfg);
    const tmp = `${WHATSAPP_BOT_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, payload, "utf-8");
    fs.renameSync(tmp, WHATSAPP_BOT_FILE);
    try {
      fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
      const bakTmp = `${PERSISTENT_BACKUP_WHATSAPP_FILE}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(bakTmp, payload, "utf-8");
      fs.renameSync(bakTmp, PERSISTENT_BACKUP_WHATSAPP_FILE);
    } catch {
    }
  }
  function appendWhatsAppLog(cfg, direction, phone, text, status) {
    cfg.recentLogs.unshift({
      id: `walog_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      time: (/* @__PURE__ */ new Date()).toISOString(),
      direction,
      phone,
      text: text.slice(0, 260),
      status
    });
    if (cfg.recentLogs.length > 40) {
      cfg.recentLogs = cfg.recentLogs.slice(0, 40);
    }
  }
  async function sendWhatsAppGraphMessage(cfg, to, messageBody, logPreview) {
    if (!cfg.phoneNumberId || !cfg.accessToken) {
      return { ok: false, error: "Falta configurar Phone Number ID o Access Token." };
    }
    try {
      const url = `https://graph.facebook.com/v22.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to,
          ...messageBody
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = json?.error?.message || `HTTP ${res.status}`;
        appendWhatsAppLog(cfg, "out", to, logPreview, `Error: ${errMsg}`);
        writeWhatsAppBotConfig(cfg);
        return { ok: false, error: errMsg, data: json };
      }
      appendWhatsAppLog(cfg, "out", to, logPreview, "Enviado");
      writeWhatsAppBotConfig(cfg);
      return { ok: true, data: json };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error de red con Meta Graph API";
      appendWhatsAppLog(cfg, "out", to, logPreview, `Error: ${msg}`);
      writeWhatsAppBotConfig(cfg);
      return { ok: false, error: msg };
    }
  }
  function sendCheckinInteractiveButtons(cfg, to, greetingText) {
    return sendWhatsAppGraphMessage(
      cfg,
      to,
      {
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: greetingText },
          action: {
            buttons: [
              { type: "reply", reply: { id: "btn_entrada", title: "Registrar Entrada" } },
              { type: "reply", reply: { id: "btn_salida", title: "Registrar Salida" } }
            ]
          }
        }
      },
      `[Botones Entrada/Salida] ${greetingText}`
    );
  }
  app.get("/api/whatsapp/config", (req, res) => {
    const cfg = readWhatsAppBotConfig();
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https");
    const host = String(req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000");
    const suggestedOrigin = `${proto}://${host}`;
    return res.json({
      ok: true,
      enabled: cfg.enabled,
      phoneNumberId: cfg.phoneNumberId,
      hasAccessToken: Boolean(cfg.accessToken),
      maskedAccessToken: maskSecretToken(cfg.accessToken),
      verifyToken: cfg.verifyToken,
      portalUrl: cfg.portalUrl || suggestedOrigin,
      webhookUrl: `${(cfg.portalUrl || suggestedOrigin).replace(/\/+$/, "")}/api/whatsapp/webhook`,
      phoneBindings: cfg.phoneBindings,
      recentLogs: cfg.recentLogs,
      updatedAt: cfg.updatedAt
    });
  });
  app.post("/api/whatsapp/config", (req, res) => {
    const body = req.body || {};
    const cfg = readWhatsAppBotConfig();
    if (typeof body.enabled === "boolean") cfg.enabled = body.enabled;
    if (typeof body.phoneNumberId === "string") cfg.phoneNumberId = body.phoneNumberId.trim();
    if (typeof body.accessToken === "string" && body.accessToken.trim()) {
      cfg.accessToken = body.accessToken.trim();
    }
    if (typeof body.verifyToken === "string" && body.verifyToken.trim()) {
      cfg.verifyToken = body.verifyToken.trim();
    }
    if (typeof body.portalUrl === "string") {
      cfg.portalUrl = body.portalUrl.trim().replace(/\/+$/, "");
    }
    writeWhatsAppBotConfig(cfg);
    return res.json({
      ok: true,
      enabled: cfg.enabled,
      phoneNumberId: cfg.phoneNumberId,
      hasAccessToken: Boolean(cfg.accessToken),
      maskedAccessToken: maskSecretToken(cfg.accessToken),
      verifyToken: cfg.verifyToken,
      portalUrl: cfg.portalUrl
    });
  });
  app.post("/api/whatsapp/test", async (req, res) => {
    const body = req.body || {};
    const cfg = readWhatsAppBotConfig();
    const phoneNumberId = String(body.phoneNumberId || cfg.phoneNumberId || "").trim();
    const accessToken = String(body.accessToken || cfg.accessToken || "").trim();
    if (!phoneNumberId || !accessToken) {
      return res.status(400).json({
        ok: false,
        error: "Ingresa el Phone Number ID y el Access Token para probar la conexi\xF3n."
      });
    }
    try {
      const url = `https://graph.facebook.com/v22.0/${encodeURIComponent(
        phoneNumberId
      )}?fields=display_phone_number,verified_name,quality_rating`;
      const metaRes = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const data = await metaRes.json().catch(() => ({}));
      if (!metaRes.ok) {
        return res.status(400).json({
          ok: false,
          error: data?.error?.message || `Meta respondi\xF3 con c\xF3digo ${metaRes.status}. Revisa el Phone Number ID y el Token.`
        });
      }
      return res.json({
        ok: true,
        displayPhoneNumber: data.display_phone_number || "",
        verifiedName: data.verified_name || "",
        qualityRating: data.quality_rating || "",
        message: `Conexi\xF3n exitosa con Meta: ${data.verified_name || "WhatsApp Business"} (${data.display_phone_number || phoneNumberId})`
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : "Error de red contactando a Meta."
      });
    }
  });
  app.post("/api/whatsapp/send-test", async (req, res) => {
    const body = req.body || {};
    const to = String(body.to || "").replace(/\D/g, "");
    if (!to || to.length < 10) {
      return res.status(400).json({
        ok: false,
        error: "Ingresa un n\xFAmero de WhatsApp destino con c\xF3digo de pa\xEDs (ej. 523312345678)."
      });
    }
    const cfg = readWhatsAppBotConfig();
    const text = String(body.message || "").trim() || "\u2705 Prueba exitosa: tu Bot de Asistencia CemenQtime ya est\xE1 conectado a Meta WhatsApp Cloud API.";
    const result = await sendWhatsAppGraphMessage(
      cfg,
      to,
      { type: "text", text: { body: text } },
      text
    );
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, message: `Mensaje enviado a +${to}.` });
  });
  app.delete("/api/whatsapp/bindings/:phoneKey", (req, res) => {
    const cfg = readWhatsAppBotConfig();
    delete cfg.phoneBindings[req.params.phoneKey];
    writeWhatsAppBotConfig(cfg);
    return res.json({ ok: true, phoneBindings: cfg.phoneBindings });
  });
  app.get("/api/whatsapp/webhook", (req, res) => {
    const mode = String(req.query["hub.mode"] || "");
    const token = String(req.query["hub.verify_token"] || "");
    const challenge = String(req.query["hub.challenge"] || "");
    const cfg = readWhatsAppBotConfig();
    if (mode === "subscribe" && token && token === cfg.verifyToken) {
      console.log("[WhatsAppBot] Webhook verificado exitosamente por Meta.");
      return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
  });
  app.post("/api/whatsapp/webhook", async (req, res) => {
    res.sendStatus(200);
    try {
      const cfg = readWhatsAppBotConfig();
      if (!cfg.enabled || !cfg.phoneNumberId || !cfg.accessToken) return;
      const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
      for (const entry of entries) {
        const changes = Array.isArray(entry?.changes) ? entry.changes : [];
        for (const change of changes) {
          const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
          for (const msg of messages) {
            const from = String(msg?.from || "").trim();
            if (!from) continue;
            const phoneKey = normalizeWaPhoneKey(from);
            let incomingText = "";
            let buttonId = "";
            if (msg.type === "text") {
              incomingText = String(msg.text?.body || "").trim();
            } else if (msg.type === "interactive" && msg.interactive?.button_reply) {
              buttonId = String(msg.interactive.button_reply.id || "").trim();
              incomingText = String(msg.interactive.button_reply.title || buttonId).trim();
            } else {
              incomingText = `[${msg.type || "mensaje"}]`;
            }
            appendWhatsAppLog(cfg, "in", from, incomingText, "Recibido");
            writeWhatsAppBotConfig(cfg);
            const lower = incomingText.toLowerCase();
            const binding = cfg.phoneBindings[phoneKey];
            if (binding && (lower === "cambiar" || lower === "desvincular")) {
              delete cfg.phoneBindings[phoneKey];
              writeWhatsAppBotConfig(cfg);
              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: "text",
                  text: {
                    body: "\u{1F504} Tu WhatsApp fue desvinculado.\n\nResponde ahora \xFAnicamente con tu *N\xFAmero de Empleado* (ejemplo: 00615) para vincularlo nuevamente."
                  }
                },
                "Desvinculado por solicitud del usuario"
              );
              continue;
            }
            if (!binding) {
              const onlyDigits = incomingText.replace(/^#/, "").trim();
              if (/^\d{1,6}$/.test(onlyDigits)) {
                const padded = onlyDigits.padStart(5, "0");
                const db = readDatabase();
                const empMap = db.empleadosDB || {};
                const foundEmp = empMap[padded] || empMap[onlyDigits] || Object.values(empMap).find(
                  (e) => e && String(e.id || "").replace(/^0+/, "") === onlyDigits.replace(/^0+/, "")
                );
                if (foundEmp && (foundEmp.status || "activo") !== "inactivo") {
                  cfg.phoneBindings[phoneKey] = {
                    empleadoId: String(foundEmp.id || padded),
                    nombre: String(foundEmp.nombre || `Empleado ${padded}`),
                    supervisor: String(foundEmp.jefe || "PROMOTORES CAMPO"),
                    puesto: foundEmp.puesto ? String(foundEmp.puesto) : void 0,
                    linkedAt: (/* @__PURE__ */ new Date()).toISOString()
                  };
                  writeWhatsAppBotConfig(cfg);
                  await sendCheckinInteractiveButtons(
                    cfg,
                    from,
                    `\u2705 \xA1Hola ${foundEmp.nombre}! Tu WhatsApp qued\xF3 vinculado al ID #${foundEmp.id || padded}.

\xBFQu\xE9 deseas registrar ahora?`
                  );
                  continue;
                }
                await sendWhatsAppGraphMessage(
                  cfg,
                  from,
                  {
                    type: "text",
                    text: {
                      body: `\u26A0\uFE0F No encontr\xE9 un colaborador activo con el n\xFAmero *${padded}* en el padr\xF3n de CemenQtime.

Verifica tu n\xFAmero de empleado e int\xE9ntalo de nuevo o avisa a RH.`
                    }
                  },
                  `ID ${padded} no encontrado`
                );
                continue;
              }
              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: "text",
                  text: {
                    body: "\u{1F44B} \xA1Hola! Soy el asistente de checador *CemenQtime*.\n\nPara vincular tu WhatsApp por primera vez, responde \xFAnicamente con tu *N\xFAmero de Empleado* (ejemplo: 00615)."
                  }
                },
                "Solicitud de N\xFAmero de Empleado"
              );
              continue;
            }
            const wantsEntrada = buttonId === "btn_entrada" || lower === "entrada" || lower.includes("registrar entrada");
            const wantsSalida = buttonId === "btn_salida" || lower === "salida" || lower.includes("registrar salida");
            if (wantsEntrada || wantsSalida) {
              cleanupExpiredFieldTokens();
              const tipo = wantsSalida ? "salida" : "entrada";
              const token = crypto.randomBytes(12).toString("hex");
              const now = Date.now();
              fieldCheckinTokens.set(token, {
                token,
                employeeId: binding.empleadoId,
                employeeName: binding.nombre,
                supervisor: binding.supervisor,
                puesto: binding.puesto,
                tipo,
                createdAt: new Date(now).toISOString(),
                expiresAt: new Date(now + 20 * 60 * 1e3).toISOString(),
                used: false
              });
              const baseUrl = (cfg.portalUrl || "").replace(/\/+$/, "");
              const link = baseUrl ? `${baseUrl}/?checkin=${token}` : `/?checkin=${token}`;
              const label = tipo === "entrada" ? "ENTRADA" : "SALIDA";
              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: "text",
                  text: {
                    preview_url: true,
                    body: `\u{1F4CD} *${binding.nombre}* (#${binding.empleadoId})

Toca este enlace para registrar tu *${label}* con selfie y ubicaci\xF3n GPS (v\xE1lido 20 min):

${link}`
                  }
                },
                `Enlace ${label} enviado (?checkin=${token.slice(0, 6)}...)`
              );
              continue;
            }
            await sendCheckinInteractiveButtons(
              cfg,
              from,
              `\u{1F44B} \xA1Hola *${binding.nombre}*!

Selecciona qu\xE9 movimiento deseas registrar:`
            );
          }
        }
      }
    } catch (err) {
      console.error("[WhatsAppBot] Error procesando webhook:", err);
    }
  });
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    const staticGzipCache = /* @__PURE__ */ new Map();
    const COMPRESSIBLE_MIME = {
      ".js": "application/javascript; charset=utf-8",
      ".mjs": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".svg": "image/svg+xml; charset=utf-8",
      ".json": "application/json; charset=utf-8"
    };
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      const acceptEnc = String(req.headers["accept-encoding"] || "");
      if (!acceptEnc.includes("gzip")) return next();
      const cleanUrl = (req.path || "/").split("?")[0];
      const ext = path.extname(cleanUrl).toLowerCase();
      const contentType = COMPRESSIBLE_MIME[ext];
      if (!contentType) return next();
      const resolved = path.resolve(distPath, `.${cleanUrl}`);
      const normalizedDistPrefix = distPath.endsWith(path.sep) ? distPath : `${distPath}${path.sep}`;
      if (!resolved.startsWith(normalizedDistPrefix)) return next();
      const cached = staticGzipCache.get(resolved);
      if (cached) {
        res.setHeader("Content-Type", cached.contentType);
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader(
          "Cache-Control",
          cached.isAsset ? "public, max-age=31536000, immutable" : "no-cache"
        );
        return res.send(cached.buf);
      }
      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return next();
        const rawBuf = fs.readFileSync(resolved);
        const gzBuf = zlib.gzipSync(rawBuf, { level: zlib.constants.Z_BEST_SPEED });
        const isAsset = cleanUrl.startsWith("/assets/");
        staticGzipCache.set(resolved, { buf: gzBuf, contentType, isAsset });
        res.setHeader("Content-Type", contentType);
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader(
          "Cache-Control",
          isAsset ? "public, max-age=31536000, immutable" : "no-cache"
        );
        return res.send(gzBuf);
      } catch {
        return next();
      }
    });
    app.use(
      "/assets",
      express.static(path.join(distPath, "assets"), {
        maxAge: "1y",
        immutable: true
      })
    );
    app.use(
      express.static(distPath, {
        maxAge: "1h",
        setHeaders: (res, filePath) => {
          if (filePath.endsWith("index.html")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        }
      })
    );
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`\u2713 CemenQtime Server corriendo en http://0.0.0.0:${PORT}`);
  });
}
startServer();
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
