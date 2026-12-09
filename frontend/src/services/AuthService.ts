import { getCurrentLocale, translate } from '../i18n';

export interface LoginCredentials {
  server: string;
  port: string;
  password: string;
}

export interface Device {
  udid: string;
  system?: any;
  script?: {
    running?: boolean;
    paused?: boolean;
    select?: string;
    [key: string]: any;
  };
  scriptStart?: {
    active: boolean;
    cancelable: boolean;
    phase?: string;
  };
  [key: string]: any;
}

const TEXT_ENCODER = new TextEncoder();

const HEX_TABLE: string[] = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'));

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

// Reusable single-threaded scratch buffers eliminate per-call TypedArray GC churn on hot WS frames.
const SHA256_W = new Uint32Array(64);
const SHA256_STATE = new Uint32Array(8);
const SHA256_TAIL = new Uint8Array(64);
const SHA256_INNER_OUT = new Uint8Array(32);
const SHA256_OUTER_OUT = new Uint8Array(32);
const RANDOM_16 = new Uint8Array(16);

interface HmacKeySchedule {
  innerInit: Uint32Array;
  outerInit: Uint32Array;
}

const HMAC_CACHE_LIMIT = 8;

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += HEX_TABLE[bytes[i]];
  }
  return hex;
}

function sha256CompressBlock(state: Uint32Array, block: Uint8Array, offset: number): void {
  const w = SHA256_W;
  for (let j = 0; j < 16; j++) {
    const idx = offset + (j << 2);
    w[j] = ((block[idx] << 24) | (block[idx + 1] << 16) | (block[idx + 2] << 8) | block[idx + 3]) >>> 0;
  }

  for (let j = 16; j < 64; j++) {
    const w15 = w[j - 15];
    const w2 = w[j - 2];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
  }

  let a = state[0], b = state[1], c = state[2], d = state[3];
  let e = state[4], f = state[5], g = state[6], h = state[7];

  for (let j = 0; j < 64; j++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[j] + w[j]) >>> 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) >>> 0;

    h = g; g = f; f = e; e = (d + temp1) >>> 0;
    d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
  }

  state[0] = (state[0] + a) >>> 0;
  state[1] = (state[1] + b) >>> 0;
  state[2] = (state[2] + c) >>> 0;
  state[3] = (state[3] + d) >>> 0;
  state[4] = (state[4] + e) >>> 0;
  state[5] = (state[5] + f) >>> 0;
  state[6] = (state[6] + g) >>> 0;
  state[7] = (state[7] + h) >>> 0;
}

function sha256Finalize(
  state: Uint32Array,
  message: Uint8Array,
  prefixByteLen: number,
  out: Uint8Array,
): void {
  const msgLen = message.length;
  const fullBlocksEnd = msgLen & ~63;
  for (let offset = 0; offset < fullBlocksEnd; offset += 64) {
    sha256CompressBlock(state, message, offset);
  }

  const rem = msgLen - fullBlocksEnd;
  const tail = SHA256_TAIL;
  for (let i = 0; i < rem; i++) {
    tail[i] = message[fullBlocksEnd + i];
  }
  tail[rem] = 0x80;

  if (rem >= 56) {
    tail.fill(0, rem + 1, 64);
    sha256CompressBlock(state, tail, 0);
    tail.fill(0, 0, 56);
  } else {
    tail.fill(0, rem + 1, 56);
  }

  const totalBytes = prefixByteLen + msgLen;
  const bitLenHi = Math.floor(totalBytes / 0x20000000);
  const bitLenLo = (totalBytes * 8) >>> 0;
  tail[56] = (bitLenHi >>> 24) & 0xff;
  tail[57] = (bitLenHi >>> 16) & 0xff;
  tail[58] = (bitLenHi >>> 8) & 0xff;
  tail[59] = bitLenHi & 0xff;
  tail[60] = (bitLenLo >>> 24) & 0xff;
  tail[61] = (bitLenLo >>> 16) & 0xff;
  tail[62] = (bitLenLo >>> 8) & 0xff;
  tail[63] = bitLenLo & 0xff;
  sha256CompressBlock(state, tail, 0);

  for (let i = 0; i < 8; i++) {
    const v = state[i];
    const o = i << 2;
    out[o] = (v >>> 24) & 0xff;
    out[o + 1] = (v >>> 16) & 0xff;
    out[o + 2] = (v >>> 8) & 0xff;
    out[o + 3] = v & 0xff;
  }
}

export class AuthService {
  private static instance: AuthService;
  private isAuthenticated: boolean = false;
  private currentCredentials: LoginCredentials | null = null;
  private serverTimeOffsetSec: number = 0;
  private hmacScheduleCache = new Map<string, HmacKeySchedule>();
  private cachedRawPassword: string | null = null;
  private cachedPasshash: string = '';

  static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();
    }
    return AuthService.instance;
  }

  private constructor() {}

  /**
   * 设置服务端时间偏移（serverTime - localTime，单位秒）
   */
  setServerTimeOffset(offsetSeconds: number) {
    if (Number.isFinite(offsetSeconds)) {
      this.serverTimeOffsetSec = Math.round(offsetSeconds);
    }
  }

  /**
   * 获取用于签名的时间戳（本地时间 + 服务端偏移）
   */
  getServerTimestamp(): number {
    return Math.floor(Date.now() / 1000) + this.serverTimeOffsetSec;
  }

  private isAuthDebugEnabled(): boolean {
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem('xxt_auth_debug') === '1') {
        return true;
      }
    } catch {
      // ignore
    }
    return Boolean(import.meta?.env?.VITE_XXT_AUTH_DEBUG);
  }

  /**
   * 纯JavaScript SHA-256实现（完全不依赖crypto API，复用静态缓冲减少高频帧分配）
   */
  private sha256Into(message: Uint8Array, out: Uint8Array): Uint8Array {
    SHA256_STATE.set(SHA256_INIT);
    sha256Finalize(SHA256_STATE, message, 0, out);
    return out;
  }

  private getHmacSchedule(key: string): HmacKeySchedule {
    const cached = this.hmacScheduleCache.get(key);
    if (cached) {
      return cached;
    }

    const keyBytes = TEXT_ENCODER.encode(key);
    const blockSize = 64;
    const paddedKey = new Uint8Array(blockSize);
    if (keyBytes.length > blockSize) {
      this.sha256Into(keyBytes, SHA256_INNER_OUT);
      paddedKey.set(SHA256_INNER_OUT);
    } else {
      paddedKey.set(keyBytes);
    }

    const padBlock = new Uint8Array(blockSize);
    const innerInit = new Uint32Array(SHA256_INIT);
    for (let i = 0; i < blockSize; i++) {
      padBlock[i] = paddedKey[i] ^ 0x36;
    }
    sha256CompressBlock(innerInit, padBlock, 0);

    const outerInit = new Uint32Array(SHA256_INIT);
    for (let i = 0; i < blockSize; i++) {
      padBlock[i] = paddedKey[i] ^ 0x5c;
    }
    sha256CompressBlock(outerInit, padBlock, 0);

    const schedule: HmacKeySchedule = { innerInit, outerInit };
    if (this.hmacScheduleCache.size >= HMAC_CACHE_LIMIT) {
      const oldestKey = this.hmacScheduleCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.hmacScheduleCache.delete(oldestKey);
      }
    }
    this.hmacScheduleCache.set(key, schedule);
    return schedule;
  }

  /**
   * HMAC-SHA256 实现（预压缩 ipad/opad 状态并缓存，避免每帧重复编码和拼接）
   */
  public hmacSHA256(key: string, message: string): string {
    const schedule = this.getHmacSchedule(key);
    const messageBytes = TEXT_ENCODER.encode(message);

    // 内部哈希: SHA-256(key ⊕ ipad || message)
    SHA256_STATE.set(schedule.innerInit);
    sha256Finalize(SHA256_STATE, messageBytes, 64, SHA256_INNER_OUT);

    // 外部哈希: SHA-256(key ⊕ opad || innerHash)
    SHA256_STATE.set(schedule.outerInit);
    sha256Finalize(SHA256_STATE, SHA256_INNER_OUT, 64, SHA256_OUTER_OUT);

    return bytesToHex(SHA256_OUTER_OUT);
  }

  /**
   * 计算 SHA-256 十六进制摘要
   */
  public sha256HexFromBytes(data: Uint8Array): string {
    this.sha256Into(data, SHA256_OUTER_OUT);
    return bytesToHex(SHA256_OUTER_OUT);
  }

  /**
   * 计算字符串的 SHA-256 十六进制摘要
   */
  public sha256HexFromString(value: string): string {
    return this.sha256HexFromBytes(TEXT_ENCODER.encode(value));
  }

  /**
   * 生成随机 nonce（32 字节十六进制）
   */
  public generateNonce(): string {
    crypto.getRandomValues(RANDOM_16);
    return bytesToHex(RANDOM_16);
  }

  /**
   * 生成 UUID（支持非安全上下文）
   * 在 HTTPS 或 localhost 环境下使用 crypto.randomUUID()，
   * 在 HTTP 环境下使用 crypto.getRandomValues() 作为后备方案
   */
  public generateUUID(): string {
    // crypto.randomUUID 仅在安全上下文（HTTPS/localhost）下可用
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    // 后备方案：使用 crypto.getRandomValues 生成 UUIDv4
    crypto.getRandomValues(RANDOM_16);
    // 设置 UUIDv4 版本位 (version 4)
    RANDOM_16[6] = (RANDOM_16[6] & 0x0f) | 0x40;
    // 设置变体位 (variant 1)
    RANDOM_16[8] = (RANDOM_16[8] & 0x3f) | 0x80;
    // 转换为 UUID 字符串格式
    const hex = bytesToHex(RANDOM_16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }

  /**
   * 生成稳定 JSON 字符串（按 key 排序）
   */
  public stableStringify(value: any): string {
    if (value === null) return 'null';
    const type = typeof value;
    if (type === 'number') return Number.isFinite(value) ? String(value) : 'null';
    if (type === 'boolean') return String(value);
    if (type === 'string') return JSON.stringify(value);
    if (type !== 'object') return JSON.stringify(value);
    if (typeof value.toJSON === 'function') {
      return this.stableStringify(value.toJSON());
    }
    if (Array.isArray(value)) {
      return `[${value.map(item => this.stableStringify(item)).join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const v = value[key];
      if (typeof v === 'undefined') continue;
      parts.push(`${JSON.stringify(key)}:${this.stableStringify(v)}`);
    }
    return `{${parts.join(',')}}`;
  }

  private getPasshash(password: string): string {
    if (password.startsWith('__STORED_PASSHASH__')) {
      return password.substring('__STORED_PASSHASH__'.length);
    }
    if (this.cachedRawPassword === password) {
      return this.cachedPasshash;
    }
    const derived = this.hmacSHA256('XXTouch', password);
    this.cachedRawPassword = password;
    this.cachedPasshash = derived;
    return derived;
  }

  private buildHttpSignatureBase(ts: number, nonce: string, method: string, path: string, bodyHash: string): string {
    return `${ts}\n${nonce}\n${method}\n${path}\n${bodyHash}`;
  }

  private buildMessageSignatureBase(ts: number, nonce: string, type: string, bodyHash: string): string {
    return `${ts}\n${nonce}\n${type}\n${bodyHash}`;
  }

  /**
   * 生成 HTTP 请求签名
   */
  public generateHttpSignature(
    password: string,
    timestamp: number,
    nonce: string,
    method: string,
    path: string,
    bodyHash: string
  ): string {
    const passhash = this.getPasshash(password);
    const base = this.buildHttpSignatureBase(timestamp, nonce, method, path, bodyHash);
    return this.hmacSHA256(passhash, base);
  }

  /**
   * 生成 WebSocket 消息签名
   */
  public generateMessageSignature(
    password: string,
    timestamp: number,
    nonce: string,
    type: string,
    bodyHash: string
  ): string {
    const passhash = this.getPasshash(password);
    const base = this.buildMessageSignatureBase(timestamp, nonce, type, bodyHash);
    return this.hmacSHA256(passhash, base);
  }

  /**
   * 创建控制命令消息
   * 对于 control/command 类型的消息，会自动生成 requestId 用于请求-响应匹配
   */
  createControlMessage(password: string, type: string, body?: any): any {
    const timestamp = this.getServerTimestamp();
    const nonce = this.generateNonce();
    
    // 对于 control/command 消息，自动生成 requestId
    let finalBody = body;
    if (type === 'control/command' && body && typeof body === 'object') {
      finalBody = {
        ...body,
        requestId: body.requestId || this.generateUUID()
      };
    }

    const bodyHash = finalBody === undefined ? '' : this.sha256HexFromString(this.stableStringify(finalBody));
    const signature = this.generateMessageSignature(password, timestamp, nonce, type, bodyHash);
    if (this.isAuthDebugEnabled()) {
      try {
        console.log('[auth][ws] signature', {
          type,
          ts: timestamp,
          nonce,
          bodyHash,
          sign: signature,
        });
      } catch {
        // ignore
      }
    }
    
    return {
      ts: timestamp,
      nonce: nonce,
      sign: signature,
      type: type,
      body: finalBody
    };
  }

  /**
   * 获取 WebSocket URL
   */
  getWebSocketUrl(server: string, port: string, locale?: string): string {
    const schemeHint = this.getSchemeHint(server);
    const wsScheme = schemeHint
      ? (schemeHint === 'https' ? 'wss' : 'ws')
      : (this.getDefaultHttpScheme() === 'https' ? 'wss' : 'ws');
    const host = this.stripProtocolAndPath(server);
    const localeQuery = locale ? `?locale=${encodeURIComponent(locale)}` : '';
    return `${wsScheme}://${host}:${port}/api/ws${localeQuery}`;
  }

  /**
   * 获取 HTTP Base URL
   */
  getHttpBaseUrl(server: string, port: string): string {
    const scheme = this.getSchemeHint(server) || this.getDefaultHttpScheme();
    const host = this.stripProtocolAndPath(server);
    return `${scheme}://${host}:${port}`;
  }

  /**
   * 清理服务器地址（去掉协议与路径）
   */
  getServerHost(server: string): string {
    return this.stripProtocolAndPath(server);
  }

  /**
   * 验证登录凭据格式
   */
  validateCredentials(credentials: LoginCredentials): { valid: boolean; error?: string; errorKey?: string } {
    if (!credentials.server.trim()) {
      return { valid: false, error: translate(getCurrentLocale(), 'login.server_required'), errorKey: 'login.server_required' };
    }
    
    if (!credentials.port.trim()) {
      return { valid: false, error: translate(getCurrentLocale(), 'login.port_required'), errorKey: 'login.port_required' };
    }
    
    const portNum = parseInt(credentials.port);
    if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
      return { valid: false, error: translate(getCurrentLocale(), 'login.port_invalid'), errorKey: 'login.port_invalid' };
    }
    
    if (!credentials.password.trim()) {
      return { valid: false, error: translate(getCurrentLocale(), 'login.password_required'), errorKey: 'login.password_required' };
    }
    
    return { valid: true };
  }

  /**
   * 设置认证状态
   */
  setAuthenticated(authenticated: boolean, credentials?: LoginCredentials) {
    const nextCredentials = authenticated ? credentials ?? null : null;
    const previous = this.currentCredentials;
    if (!nextCredentials || !previous || previous.server !== nextCredentials.server ||
        previous.port !== nextCredentials.port || previous.password !== nextCredentials.password) {
      this.hmacScheduleCache.clear();
      this.cachedRawPassword = null;
      this.cachedPasshash = '';
    }
    this.isAuthenticated = authenticated;
    this.currentCredentials = nextCredentials;
  }

  /**
   * 获取认证状态
   */
  getIsAuthenticated(): boolean {
    return this.isAuthenticated;
  }

  /**
   * 获取当前凭据
   */
  getCurrentCredentials(): LoginCredentials | null {
    return this.currentCredentials;
  }

  /**
   * 登出
   */
  respring() {
    this.setAuthenticated(false);
  }

  private getDefaultHttpScheme(): 'http' | 'https' {
    return window.location.protocol === 'https:' ? 'https' : 'http';
  }

  private getSchemeHint(server: string): 'http' | 'https' | null {
    const trimmed = server.trim();
    if (/^https:\/\//i.test(trimmed)) return 'https';
    if (/^http:\/\//i.test(trimmed)) return 'http';
    if (/^wss:\/\//i.test(trimmed)) return 'https';
    if (/^ws:\/\//i.test(trimmed)) return 'http';
    return null;
  }

  private stripProtocolAndPath(server: string): string {
    const trimmed = server.trim();
    if (!trimmed) return trimmed;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
      try {
        const url = new URL(trimmed);
        if (!url.hostname) return trimmed;
        return url.hostname.includes(':') ? `[${url.hostname}]` : url.hostname;
      } catch {
        // fall through
      }
    }
    const withoutProtocol = trimmed.replace(/^(https?:\/\/|wss?:\/\/)/i, '');
    const withoutPath = withoutProtocol.replace(/[/?#].*$/, '');
    // IPv6 in brackets: [::1]:46980
    if (withoutPath.startsWith('[')) {
      const endIndex = withoutPath.indexOf(']');
      if (endIndex !== -1) {
        return withoutPath.slice(0, endIndex + 1);
      }
      return withoutPath;
    }
    const hostPortMatch = withoutPath.match(/^(.+):(\d{1,5})$/);
    if (hostPortMatch && hostPortMatch[1].indexOf(':') === -1) {
      return hostPortMatch[1];
    }
    return withoutPath;
  }
}
