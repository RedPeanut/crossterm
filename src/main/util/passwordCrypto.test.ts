import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { EnvironmentService } from '../../common/service/EnvironmentService';
import { AppService } from '../service/AppService';
import { MainFileService } from '../service/MainFileService';
import { decryptPassword, encryptPassword, getMachineId, isEncryptedPassword } from './passwordCrypto';

describe('#passwordCrypto', function() {

  it('reads machine id', function() {
    expect(getMachineId()).toMatch(/\S+/);
  });

  it('round trips, passes plain text and fails with another key', function() {
    const encrypted = encryptPassword('비밀1234');
    const otherPcEncrypted = encryptPassword('p', crypto.randomBytes(32));
    expect({
      prefixed: isEncryptedPassword(encrypted),
      randomIv: encrypted !== encryptPassword('비밀1234'),
      notTwice: encryptPassword(encrypted) === encrypted,
      empty: encryptPassword(''),
      decrypted: decryptPassword(encrypted),
      plain: decryptPassword('plain'),
      otherPc: decryptPassword(otherPcEncrypted),
      broken: decryptPassword('enc:v1:AAAA'),
    }).toEqual({
      prefixed: true,
      randomIv: true,
      notTwice: true,
      empty: '',
      decrypted: '비밀1234',
      plain: 'plain',
      otherPc: undefined,
      broken: undefined,
    });
  });
});

describe('#AppService session password', function() {

  let userDataPath: string;
  let sessionsDir: string;
  let appService: AppService;

  beforeEach(function() {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'crossterm-password-'));
    sessionsDir = path.join(userDataPath, 'user', 'sessions');
    fs.mkdirSync(sessionsDir, { recursive: true });
    const environmentService: EnvironmentService = { userDataPath };
    appService = new AppService(environmentService, new MainFileService());
  });

  afterEach(function() {
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('encrypts on write and decrypts on read', async function() {
    fs.writeFileSync(path.join(sessionsDir, 'plain'), JSON.stringify({ type: 'remote', url: { host: 'h', port: 22, username: 'u', password: 'old' } }));
    fs.writeFileSync(path.join(sessionsDir, 'other'), JSON.stringify({ type: 'remote', url: { host: 'h', port: 22, username: 'u', password: encryptPassword('x', crypto.randomBytes(32)) } }));
    await appService.writeSessionFile(path.join(sessionsDir, 'saved'), { type: 'remote', url: { host: 'h', port: 22, username: 'u', password: 'new' } });

    const onDisk = JSON.parse(fs.readFileSync(path.join(sessionsDir, 'saved'), 'utf8')).url.password;
    const items = await appService.readSessionsDir();
    expect({
      onDiskEncrypted: isEncryptedPassword(onDisk),
      read: Object.fromEntries(items.map(item => [item.name, item.url?.password])),
    }).toEqual({
      onDiskEncrypted: true,
      read: { other: '', plain: 'old', saved: 'new' },
    });
  });

  it('refuses to write outside the sessions folder', async function() {
    await expect(appService.writeSessionFile(path.join(userDataPath, 'settings.json'), { type: 'remote' })).rejects.toThrow();
  });
});
