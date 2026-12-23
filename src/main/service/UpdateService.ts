import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { localize } from '../../common/nls';
import { ConfigurationService } from '../../common/service/ConfigurationService';
import { DialogService } from '../../common/service/DialogService';
import { StorageService } from '../../common/service/StorageService';

/** 사용자가 "이 버전 다시 알리지 않기"를 고른 버전 */
export const skippedVersionStorageKey = 'update.skippedVersion';
/** 기동 시 업데이트 확인 여부 설정 키 */
export const checkOnStartupConfigKey = 'update.checkOnStartup';

const releasePageUrl = 'https://github.com/RedPeanut/crossterm/releases/tag/v{0}';

/**
 * electron-updater 의 `autoUpdater` 중 여기서 쓰는 부분.
 * 테스트에서는 fake 를 넣는다.
 */
export interface Updater {
  checkForUpdates(): Promise<{ updateInfo: { version: string } } | null>;
  /** 마지막으로 확인한 버전을 내려받는다. (autoInstall 일 때만 쓴다) */
  downloadUpdate(): Promise<unknown>;
}

export interface UpdateServiceOptions {
  updater: Updater;
  currentVersion: string;
  openExternal: (url: string) => Promise<void>;
  /**
   * 앱 안에서 내려받아 설치할지. 거짓이면 릴리스 페이지를 열어 사용자에게 맡긴다.
   * (mac 은 Developer ID 서명이 없어 자동 설치가 불가능하다)
   */
  autoInstall: boolean;
  /** 앱을 종료하고 내려받은 업데이트를 설치한다. */
  quitAndInstall: () => void;
  /** 팝업을 띄울 창. 없으면 창 없이 띄운다. */
  getWindow?: () => BrowserWindow | undefined;
}

/**
 * 새 버전을 확인해서 팝업으로 알린다. (Notepad++ 방식)
 *
 * - autoInstall(Windows, Linux): 팝업에서 설치를 고르면 내려받은 뒤 재시작하여 설치한다.
 * - 그 외(mac): 릴리스 페이지를 열어 사용자에게 맡긴다.
 */
export class UpdateService {

  private checking = false;
  private downloading = false;
  /** 내려받기를 마친 버전. 다시 확인해도 또 받지 않고 바로 설치 팝업을 띄운다. */
  private downloadedVersion: string | undefined;

  constructor(
    private readonly options: UpdateServiceOptions,
    private readonly storageService: StorageService,
    private readonly configurationService: ConfigurationService,
    private readonly dialogService: DialogService,
  ) {}

  /**
   * 기동 시 조용히 확인한다. 새 버전이 있을 때만 팝업을 띄우고,
   * 최신이거나 실패하면 아무것도 보여주지 않는다.
   */
  async checkOnStartup(): Promise<void> {
    const enabled = await this.configurationService.getValue<boolean>(checkOnStartupConfigKey);
    if (enabled === false) {
      return;
    }

    const result = await this.check();
    if (result.kind !== 'available') {
      return;
    }
    const skipped = await this.storageService.get<string>(skippedVersionStorageKey);
    if (skipped === result.version) {
      return;
    }
    await this.showAvailable(result.version);
  }

  /**
   * 메뉴에서 확인한다. 결과를 항상 알려준다.
   */
  async checkManually(): Promise<void> {
    const result = await this.check();
    switch (result.kind) {
      case 'available':
        await this.showAvailable(result.version);
        break;
      case 'latest':
        await this.showMessage('info',
          localize('update.latest', 'You are using the latest version.'),
          localize('update.currentVersion', 'Current version: {0}', this.options.currentVersion));
        break;
      case 'error':
        await this.showMessage('error',
          localize('update.error', 'Unable to check for updates.'),
          result.message);
        break;
      case 'busy':
        break;
    }
  }

  private async check(): Promise<{ kind: 'available'; version: string } | { kind: 'latest' } | { kind: 'error'; message: string } | { kind: 'busy' }> {
    if (this.checking) {
      return { kind: 'busy' };
    }
    this.checking = true;
    try {
      const result = await this.options.updater.checkForUpdates();
      const version = result?.updateInfo.version;
      if (version && compareVersions(version, this.options.currentVersion) > 0) {
        return { kind: 'available', version };
      }
      return { kind: 'latest' };
    } catch (e) {
      return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
    } finally {
      this.checking = false;
    }
  }

  private async showAvailable(version: string): Promise<void> {
    if (this.options.autoInstall) {
      if (this.downloadedVersion === version) {
        await this.promptInstall(version);
        return;
      }
      if (this.downloading) {
        await this.showMessage('info', localize('update.downloading', 'The update is being downloaded.'));
        return;
      }
    }

    const { response, checkboxChecked } = await this.dialogService.showMessageBox({
      type: 'info',
      title: localize('update.title', 'Update Available'),
      message: localize('update.available', 'A new version of {0} is available.', 'crossterm'),
      detail: [
        localize('update.currentVersion', 'Current version: {0}', this.options.currentVersion),
        localize('update.newVersion', 'New version: {0}', version),
      ].join('\n'),
      buttons: [
        this.options.autoInstall ? localize('update.install', 'Install') : localize('update.download', 'Download'),
        localize('update.later', 'Later'),
      ],
      defaultId: 0,
      cancelId: 1,
      checkboxLabel: localize('update.skipVersion', 'Do not notify me about this version again'),
      checkboxChecked: false,
    }, this.options.getWindow?.());

    if (checkboxChecked) {
      await this.storageService.set(skippedVersionStorageKey, version);
    }
    if (response !== 0) {
      return;
    }
    if (this.options.autoInstall) {
      await this.download(version);
    } else {
      await this.options.openExternal(releasePageUrl.replace('{0}', version));
    }
  }

  private async download(version: string): Promise<void> {
    this.downloading = true;
    try {
      await this.options.updater.downloadUpdate();
      this.downloadedVersion = version;
    } catch (e) {
      await this.showMessage('error',
        localize('update.downloadError', 'Unable to download the update.'),
        e instanceof Error ? e.message : String(e));
      return;
    } finally {
      this.downloading = false;
    }
    await this.promptInstall(version);
  }

  /**
   * 지금 재시작해서 설치할지 묻는다. 나중을 고르면 다음에 앱을 종료할 때 설치된다. (autoInstallOnAppQuit)
   */
  private async promptInstall(version: string): Promise<void> {
    const { response } = await this.dialogService.showMessageBox({
      type: 'info',
      title: localize('update.title', 'Update Available'),
      message: localize('update.ready', 'Version {0} has been downloaded.', version),
      detail: localize('update.readyDetail', 'Restart to install the update. Open terminal sessions will be closed.'),
      buttons: [
        localize('update.restart', 'Restart and Install'),
        localize('update.installOnQuit', 'Install on Next Quit'),
      ],
      defaultId: 0,
      cancelId: 1,
    }, this.options.getWindow?.());

    if (response === 0) {
      this.options.quitAndInstall();
    }
  }

  private showMessage(type: MessageBoxOptions['type'], message: string, detail?: string): Promise<MessageBoxReturnValue> {
    return this.dialogService.showMessageBox({
      type,
      title: localize('update.checkTitle', 'Check for Updates'),
      message,
      detail,
      buttons: [localize('update.ok', 'OK')],
    }, this.options.getWindow?.());
  }
}

/**
 * `1.2.3` 형식의 버전을 비교한다. prerelease 꼬리(`-beta.1`)는 무시한다.
 * @returns a > b 이면 양수, 같으면 0, 작으면 음수
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.replace(/^v/, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}
