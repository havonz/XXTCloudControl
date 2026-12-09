import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuthService } from '../AuthService';

function nodeSha256(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function nodeHmacSha256(key: string, message: string): string {
  return createHmac('sha256', key).update(message).digest('hex');
}

describe('AuthService SHA-256 & HMAC-SHA256 正确性与复用缓存', () => {
  const auth = AuthService.getInstance();

  it('SHA-256 在空串、块边界(55/56/63/64/65/119/120/128)、UTF-8 与大载荷上与 node:crypto 逐比特一致', () => {
    const samples = [
      '',
      'a',
      'abc',
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(63),
      'x'.repeat(64),
      'x'.repeat(65),
      'x'.repeat(119),
      'x'.repeat(120),
      'x'.repeat(128),
      '你好世界🚀XXTouch云控测试'.repeat(37),
      '0123456789abcdef'.repeat(256),
    ];

    for (const sample of samples) {
      expect(auth.sha256HexFromString(sample)).toBe(nodeSha256(sample));
      const bytes = new TextEncoder().encode(sample);
      expect(auth.sha256HexFromBytes(bytes)).toBe(nodeSha256(bytes));
    }
  });

  it('HMAC-SHA256 在短密钥、恰好 64 字节密钥、超长密钥与多次缓存命中上与 node:crypto 完全一致', () => {
    const keys = [
      '',
      'XXTouch',
      'k'.repeat(64),
      'long-key-'.repeat(16),
      '中文密钥🔑',
    ];
    const messages = [
      '',
      'hello',
      'm'.repeat(55),
      'm'.repeat(56),
      'm'.repeat(64),
      '1700000000\nnonce123\ncontrol/command\n' + 'a'.repeat(64),
    ];

    for (const key of keys) {
      for (const msg of messages) {
        const expected = nodeHmacSha256(key, msg);
        expect(auth.hmacSHA256(key, msg)).toBe(expected);
        // Second call hits the pre-compressed HMAC key schedule cache.
        expect(auth.hmacSHA256(key, msg)).toBe(expected);
      }
    }
  });

  it('generateMessageSignature / generateHttpSignature 在明文密码与存储 passhash 下与协议定义完全一致', () => {
    const password = 'secret-password-2026';
    const expectedPasshash = nodeHmacSha256('XXTouch', password);
    const bodyHash = nodeSha256('{"devices":["u1"],"type":"touch/move"}');

    const wsSigRaw = auth.generateMessageSignature(password, 1700000001, 'abc123', 'control/command', bodyHash);
    const wsSigStored = auth.generateMessageSignature(`__STORED_PASSHASH__${expectedPasshash}`, 1700000001, 'abc123', 'control/command', bodyHash);
    const expectedWsSig = nodeHmacSha256(expectedPasshash, `1700000001\nabc123\ncontrol/command\n${bodyHash}`);
    expect(wsSigRaw).toBe(expectedWsSig);
    expect(wsSigStored).toBe(expectedWsSig);

    const httpSig = auth.generateHttpSignature(password, 1700000002, 'def456', 'POST', '/api/scripts/send', bodyHash);
    const expectedHttpSig = nodeHmacSha256(expectedPasshash, `1700000002\ndef456\nPOST\n/api/scripts/send\n${bodyHash}`);
    expect(httpSig).toBe(expectedHttpSig);
  });

  it('同一会话可以复用签名缓存，切换服务端或结束认证时清除缓存', () => {
    const credentials = { server: 'first.example.test', port: '443', password: 'fixture-password' };
    const passhash = nodeHmacSha256('XXTouch', credentials.password);
    const cache = auth['hmacScheduleCache'];

    auth.setAuthenticated(true, credentials);
    const sign = () => auth.generateMessageSignature(credentials.password, 1, 'nonce', 'control/command', '');
    const expected = sign();
    const schedule = cache.get(passhash);
    expect(schedule).toBeDefined();

    auth.setAuthenticated(true, { ...credentials });
    expect(sign()).toBe(expected);
    expect(cache.get(passhash)).toBe(schedule);

    auth.setAuthenticated(true, { ...credentials, server: 'second.example.test' });
    expect(cache.size).toBe(0);
    expect(auth['cachedRawPassword']).toBeNull();
    expect(sign()).toBe(expected);
    expect(cache.get(passhash)).toBeDefined();

    auth.setAuthenticated(false);
    expect(cache.size).toBe(0);
    expect(auth['cachedRawPassword']).toBeNull();
    expect(auth['cachedPasshash']).toBe('');
  });

  it('高频控制帧签名可稳定高速执行', () => {
    const start = performance.now();
    for (let i = 0; i < 2000; i++) {
      auth.createControlMessage('secret-password-2026', 'control/command', {
        devices: ['udid-1'],
        type: 'touch/move',
        body: { x: i, y: i, touchTs: 1700000000000 + i },
      });
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(2000);
  });
});
