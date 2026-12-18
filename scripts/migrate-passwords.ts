/**
 * 세션 파일의 평문 비밀번호(url.password)를 machine id 키로 암호화한다.
 *
 * 사용법:
 *   npm run migrate:passwords -- [--dry-run] [--user-data <path>]
 *
 *   --dry-run            파일을 바꾸지 않고 대상만 보여준다
 *   --user-data <path>   userData 폴더 (기본: OS 별 crossterm userData)
 *
 * - 실행 전에 user/sessions 를 user/sessions.bak-<시각> 으로 통째로 백업한다.
 * - 이미 암호화된 값('enc:v1:')과 빈 비밀번호는 건너뛰므로 여러 번 돌려도 된다.
 * - 앱이 실행 중이면 저장 시 덮어쓸 수 있으니 앱을 종료한 뒤 실행한다.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { decryptPassword, encryptPassword, getMachineKey, getMachineId, isEncryptedPassword } from '../src/main/util/passwordCrypto';

const APP_NAME = 'crossterm';
// AppService.ignoreFileFolder 와 동일
const IGNORES = new Set('.git,.DS_Store,node_modules,package-lock.json,dll,dist,build'.split(','));

function defaultUserDataPath(): string {
  switch (process.platform) {
    case 'darwin': return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
    case 'win32': return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), APP_NAME);
    default: return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), APP_NAME);
  }
}

function parseArgs(argv: string[]) {
  const args = { dryRun: false, userData: defaultUserDataPath() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--user-data' && argv[i + 1]) args.userData = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

function listFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listFiles(full));
    else if (entry.isFile()) result.push(full);
  }
  return result;
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function writeFileAtomic(file: string, content: string) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function main() {
  const { dryRun, userData } = parseArgs(process.argv.slice(2));
  const sessionsDir = path.join(userData, 'user', 'sessions');
  if (!fs.existsSync(sessionsDir)) throw new Error(`Sessions folder not found: ${sessionsDir}`);

  const key = getMachineKey();

  console.log(`sessions: ${sessionsDir}${dryRun ? '  (dry run)' : ''}`);

  const files = listFiles(sessionsDir);
  const targets: { file: string, data: any, rel: string }[] = [];
  let already = 0, empty = 0, skipped = 0;

  for (const file of files) {
    const rel = path.relative(sessionsDir, file);
    let data: any;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      console.log(`  skip (not json)   ${rel}`);
      skipped++;
      continue;
    }
    const password = data?.url?.password;
    if (typeof password !== 'string' || password === '') { empty++; continue; }
    if (isEncryptedPassword(password)) {
      already++;
      if (decryptPassword(password, key) === undefined) console.log(`  warn (other pc)   ${rel}  - encrypted on another computer`);
      continue;
    }
    targets.push({ file, data, rel });
  }

  if (targets.length && !dryRun) {
    const backupDir = path.join(userData, 'user', `sessions.bak-${timestamp()}`);
    fs.cpSync(sessionsDir, backupDir, { recursive: true });
    console.log(`backup: ${backupDir}`);
  }

  for (const { file, data, rel } of targets) {
    const plain: string = data.url.password;
    const encrypted = encryptPassword(plain, key);
    if (decryptPassword(encrypted, key) !== plain) throw new Error(`Round trip failed: ${rel}`);
    if (!dryRun) {
      data.url.password = encrypted;
      writeFileAtomic(file, JSON.stringify(data, null, 2));
    }
    console.log(`  ${dryRun ? 'would encrypt' : 'encrypted'}     ${rel}`);
  }

  console.log(`\nfiles: ${files.length}, ${dryRun ? 'to encrypt' : 'encrypted'}: ${targets.length}, already encrypted: ${already}, no password: ${empty}, skipped: ${skipped}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
