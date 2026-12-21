import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { ConfigurationService } from '../../common/service/ConfigurationService';
import { DialogService } from '../../common/service/DialogService';
import { StorageService } from '../../common/service/StorageService';
import { compareVersions, skippedVersionStorageKey, Updater, UpdateService } from './UpdateService';

interface Fixture {
  latestVersion?: string;
  checkError?: Error;
  checkOnStartup?: boolean;
  skippedVersion?: string;
  /** 팝업 응답. 0 = 다운로드, 1 = 나중에 */
  response?: number;
  checkboxChecked?: boolean;
}

function setup(fixture: Fixture) {
  const dialogs: MessageBoxOptions[] = [];
  const opened: string[] = [];
  const storage = new Map<string, unknown>();
  if (fixture.skippedVersion) {
    storage.set(skippedVersionStorageKey, fixture.skippedVersion);
  }

  const updater: Updater = {
    checkForUpdates: async () => {
      if (fixture.checkError) {
        throw fixture.checkError;
      }
      return { updateInfo: { version: fixture.latestVersion ?? '0.6.26' } };
    },
  };
  const storageService = {
    get: async (key: string) => storage.get(key),
    set: async (key: string, value: unknown) => { storage.set(key, value); return true; },
  } as StorageService;
  const configurationService = {
    getValue: async () => fixture.checkOnStartup ?? true,
  } as unknown as ConfigurationService;
  const dialogService = {
    showMessageBox: async (options: MessageBoxOptions): Promise<MessageBoxReturnValue> => {
      dialogs.push(options);
      return { response: fixture.response ?? 1, checkboxChecked: fixture.checkboxChecked ?? false };
    },
  } as DialogService;

  const updateService = new UpdateService({
    updater,
    currentVersion: '0.6.26',
    openExternal: async url => { opened.push(url); },
  }, storageService, configurationService, dialogService);

  const result = () => ({
    dialogs: dialogs.map(d => ({ type: d.type, message: d.message, detail: d.detail })),
    opened,
    skippedVersion: storage.get(skippedVersionStorageKey),
  });
  return { updateService, result };
}

describe('#UpdateService', function() {

  describe('checkOnStartup', function() {

    it('새 버전이 있으면 팝업을 띄우고, 다운로드를 누르면 릴리스 페이지를 연다', async function() {
      const { updateService, result } = setup({ latestVersion: '0.6.27', response: 0 });
      await updateService.checkOnStartup();
      expect(result()).toEqual({
        dialogs: [{ type: 'info', message: 'A new version of crossterm is available.', detail: 'Current version: 0.6.26\nNew version: 0.6.27' }],
        opened: ['https://github.com/RedPeanut/crossterm/releases/tag/v0.6.27'],
        skippedVersion: undefined,
      });
    });

    it('체크박스를 고르면 건너뛴 버전으로 저장한다', async function() {
      const { updateService, result } = setup({ latestVersion: '0.6.27', response: 1, checkboxChecked: true });
      await updateService.checkOnStartup();
      expect(result()).toMatchObject({ opened: [], skippedVersion: '0.6.27' });
    });

    it('건너뛴 버전, 최신, 에러, 설정 꺼짐이면 아무것도 보여주지 않는다', async function() {
      for (const fixture of [
        { latestVersion: '0.6.27', skippedVersion: '0.6.27' },
        { latestVersion: '0.6.26' },
        { checkError: new Error('net::ERR_INTERNET_DISCONNECTED') },
        { latestVersion: '0.6.27', checkOnStartup: false },
      ]) {
        const { updateService, result } = setup(fixture);
        await updateService.checkOnStartup();
        expect(result().dialogs).toEqual([]);
      }
    });
  });

  describe('checkManually', function() {

    it('결과를 항상 알려준다', async function() {
      const messages: Array<string | undefined> = [];
      for (const fixture of [
        { latestVersion: '0.6.27', skippedVersion: '0.6.27' },
        { latestVersion: '0.6.26' },
        { checkError: new Error('404') },
      ]) {
        const { updateService, result } = setup(fixture);
        await updateService.checkManually();
        messages.push(...result().dialogs.map(d => `${d.type}: ${d.message} ${d.detail ?? ''}`.trim()));
      }
      expect(messages).toEqual([
        'info: A new version of crossterm is available. Current version: 0.6.26\nNew version: 0.6.27',
        'info: You are using the latest version. Current version: 0.6.26',
        'error: Unable to check for updates. 404',
      ]);
    });
  });

  it('compareVersions', function() {
    expect([
      compareVersions('0.6.27', '0.6.26') > 0,
      compareVersions('0.10.0', '0.9.9') > 0,
      compareVersions('v1.0.0', '1.0.0') === 0,
      compareVersions('1.0.0-beta.1', '1.0.0') === 0,
      compareVersions('0.6.26', '0.6.27') < 0,
    ]).toEqual([true, true, true, true, true]);
  });
});
