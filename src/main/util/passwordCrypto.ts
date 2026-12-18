import crypto from 'crypto';
import fs from 'fs';
import { execFileSync } from 'child_process';

/**
 * 컴퓨터 고유값(machine id)으로 만든 키로 세션 비밀번호를 양방향 암호화한다.
 * - 다른 컴퓨터에서는 키가 달라 복호화가 실패한다 (AES-GCM 인증 태그로 판별).
 * - electron 에 의존하지 않으므로 마이그레이션 스크립트에서도 그대로 쓴다.
 *
 * 저장 형식: 'enc:v1:' + base64(iv(12) | tag(16) | ciphertext)
 */

export const ENCRYPTED_PREFIX = 'enc:v1:';

const SALT = 'crossterm.session.password.v1';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** macOS: IOPlatformUUID, Windows: MachineGuid, Linux: /etc/machine-id */
export function getMachineId(): string {
  switch (process.platform) {
    case 'darwin': {
      const stdout = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' });
      const match = /"IOPlatformUUID"\s*=\s*"(?<id>[^"]+)"/.exec(stdout);
      if (match?.groups) return match.groups.id;
      break;
    }
    case 'win32': {
      // 32bit 프로세스여도 64bit 레지스트리를 보도록 /reg:64
      const stdout = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], { encoding: 'utf8', windowsHide: true });
      const match = /MachineGuid\s+REG_SZ\s+(?<id>\S+)/.exec(stdout);
      if (match?.groups) return match.groups.id;
      break;
    }
    default: {
      for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const id = fs.readFileSync(file, 'utf8').trim();
          if (id) return id;
        } catch { /* 다음 후보 */ }
      }
    }
  }
  throw new Error('Cannot read machine id');
}

let cachedKey: Buffer | undefined;

/** machine id 로부터 32 byte 키를 만든다 (프로세스 안에서 캐시) */
export function getMachineKey(): Buffer {
  if (!cachedKey) cachedKey = crypto.scryptSync(getMachineId().toLowerCase(), SALT, 32);
  return cachedKey;
}

export function isEncryptedPassword(value: string | undefined): boolean {
  return !!value && value.startsWith(ENCRYPTED_PREFIX);
}

/** 빈 문자열과 이미 암호화된 값은 그대로 돌려준다 */
export function encryptPassword(plain: string, key: Buffer = getMachineKey()): string {
  if (!plain || isEncryptedPassword(plain)) return plain;
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ENCRYPTED_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

/**
 * 평문(마이그레이션 전 값)은 그대로 돌려준다.
 * 다른 컴퓨터에서 암호화된 값 등 복호화할 수 없으면 undefined.
 */
export function decryptPassword(value: string, key: Buffer = getMachineKey()): string | undefined {
  if (!isEncryptedPassword(value)) return value;
  const buf = Buffer.from(value.slice(ENCRYPTED_PREFIX.length), 'base64');
  if (buf.length < IV_LENGTH + TAG_LENGTH) return undefined;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, IV_LENGTH));
    decipher.setAuthTag(buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([decipher.update(buf.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}
