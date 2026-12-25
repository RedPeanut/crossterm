/* eslint global-require: off, no-console: off, promise/always-return: off */

/**
 * This module executes inside of electron's main process. You can start
 * electron renderer process from here and communicate with the other processes
 * through IPC.
 *
 * When running `npm run build` or `npm run build:main`, this file is compiled to
 * `./src/main.js` using webpack. This gives us some performance wins.
 */
import path from 'path';
import fs from 'fs';
import { app, BrowserWindow, shell, screen, ipcMain, MenuItemConstructorOptions, IpcMainEvent, Menu, MenuItem, clipboard, dialog } from 'electron';
import { autoUpdater } from 'electron-updater';
import log from 'electron-log';
import * as utils from './utils';
import { SerializableContextMenuItem, SerializableMenuItem } from '../common/Types';
import { Menubar } from './Menubar';
import { TerminalLocal } from './terminal/TerminalLocal';
import { TerminalSsh } from './terminal/TerminalSsh';
import { TerminalBase, TerminalBaseOptions } from './terminal/TerminalBase';
// import PotDb from 'potdb';
// import default_configs, { ConfigsType } from '../common/configs';
import { clamp } from '../common/util/numbers';
import { MainFileService } from './service/MainFileService';
import { fileServiceId, setService, storageServiceId, configurationServiceId, appServiceId, environmentServiceId, getService, dialogServiceId, userKeybindingsServiceId } from './Service';
import { MainStorageService } from './service/MainStorageService';
import { MainConfigurationService } from './service/MainConfigurationService';
import { ConfigurationService, ConfigurationChangeEvent, serializeChangeEvent } from '../common/service/ConfigurationService';
import { AppService } from './service/AppService';
import { FileService } from '../common/service/FileService';
import { MainEnvironmentService } from './service/MainEnvironmentService';
import { registerIpcChannel } from './IpcChannel';
import { AppServiceChannel } from './ipc/AppServiceChannel';
import { FileServiceChannel } from './ipc/FileServiceChannel';
import { StorageServiceChannel } from './ipc/StorageServiceChannel';
import { DisposableStore, Disposable } from '../common/base/lifecycle';
import { ConfigurationServiceChannel } from './ipc/ConfigurationServiceChannel';
import { MainUserKeybindingsService } from './service/MainUserKeybindingsService';
import { UserKeybindingsServiceChannel } from './ipc/UserKeybindingsServiceChannel';
import { UserKeybindingsService } from '../common/service/UserKeybindingsService';
import { createDefaultLayoutState, getStoredJson, StorageService } from '../common/service/StorageService';
import { MainDialogService } from './service/MainDialogService';
import { ExportService } from './service/ExportService';
import { ImportService } from './service/ImportService';
import { DialogServiceChannel } from './ipc/DialogServiceChannel';
import { ExportServiceChannel } from './ipc/ExportServiceChannel';
import { ImportServiceChannel } from './ipc/ImportServiceChannel';
import { getLocale, localeArgPrefix, localize, setLocale } from '../common/nls';
import { configureLocaleSwitch, resolveAppLocale, syncAppleLanguages } from './locale';
import { EnvironmentService } from '../common/service/EnvironmentService';
import { UpdateService } from './service/UpdateService';
import { UpdateServiceChannel } from './ipc/UpdateServiceChannel';

class MainWindow extends Disposable {
  browserWindow: BrowserWindow | null = null;
  isDebug: boolean = false;
  menubar: Menubar;
  ipcDisposables = new DisposableStore();

  constructor() {
    super();
    if (process.env.NODE_ENV === 'production') {
      const sourceMapSupport = require('source-map-support');
      sourceMapSupport.install();
    }

    this.isDebug =
      process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';

    if (this.isDebug) {
      require('electron-debug')();
    }
  }

  installExtensions = async () => {
    const installer = require('electron-devtools-installer');
    const forceDownload = !!process.env.UPGRADE_EXTENSIONS;
    const extensions = ['REACT_DEVELOPER_TOOLS'];

    return installer
      .default(
        extensions.map((name) => installer[name]),
        forceDownload,
      )
      .catch (console.log);
  };

  getMaxScreenSize = () => {
    let rect = { x: -1, y: -1, height: -1, width: -1 };
    const _screen = screen.getDisplayMatching(rect);
    return {
      ..._screen.workArea
    }
  }

  getWindowSize = async () => {

    // restore last window size
    // if dev maxmize window

    const {
      width: maxWidth,
      height: maxHeight
    } = this.getMaxScreenSize();

    /* function getDb(): PotDb {
      const dir = path.join(app.getPath('userData'), 'potdb');
      return new PotDb(dir);
    } */

    // const db = getDb();
    // const [ key ] = [ 'initial_value' ];
    // const initial_value = await db.dict.cfg.get(key, default_configs[key]);

    const storageService = getService(storageServiceId) as StorageService;
    const layoutState = await getStoredJson(storageService, 'layoutState', createDefaultLayoutState);

    const minWidth = 800;
    const minHeight = 600;
    let width = clamp(layoutState.window_size.width, minWidth, maxWidth);
    let height = clamp(layoutState.window_size.height, minHeight, maxHeight);

    // let width = maxWidth;
    // let height = maxHeight;

    if (this.isDebug) {
      width = maxWidth;
      height = maxHeight;
    }

    return {
      x: 0, y: 0,
      width,
      height
    }
  }

  installIpc = async () => {
    const self = this;

    const terminals = new Map<string, TerminalBase>();

    /**
     * 터미널을 만들어 시작한다. 다시 연결하면 같은 uid 로 새 터미널을 만들므로,
     * 이미 바뀐(닫힌) 터미널이 늦게 보내는 이벤트는 무시한다. 안 그러면 새 터미널을 목록에서 지우거나
     * 'Connection Closed.' 를 새 연결 화면에 찍는다.
     */
    const startTerminal = (arg: TerminalBaseOptions) => {
      const { uid, type } = arg;
      const terminal: TerminalBase = type === 'remote' ? new TerminalSsh(arg) : new TerminalLocal(arg);
      const isCurrent = () => terminals.get(uid) === terminal;

      if (type === 'remote') {
        terminal.on('connected', () => {
          if (isCurrent()) this.browserWindow?.webContents.send('terminal connected', uid);
        });
        terminal.on('error', (message: string) => {
          if (isCurrent()) this.browserWindow?.webContents.send('terminal error', uid, message);
        });
      }
      terminal.on('data', (data: string) => {
        // console.log('data event is called..., data =', data);
        if (isCurrent()) this.browserWindow?.webContents.send('terminal data', data);
      });
      terminal.on('close', () => {
        if (!isCurrent()) return;
        this.browserWindow?.webContents.send('terminal closed', uid);
        terminals.delete(uid);
      });
      terminals.set(uid, terminal);
      terminal.start();
    };

    ipcMain.on('terminal new', (event, args: any[]) => {
      console.log('[main.ts/new] args =', args);
      startTerminal(args[0] as TerminalBaseOptions);
    });

    // 같은 uid(같은 탭)로 연결을 새로 맺는다. 연결 중이거나 연결돼 있으면 먼저 끊는다.
    ipcMain.on('terminal reconnect', (event, args: any[]) => {
      const arg = args[0] as TerminalBaseOptions;
      const old = terminals.get(arg.uid);
      terminals.delete(arg.uid);
      void old?.destroy();
      startTerminal(arg);
    });

    ipcMain.on('terminal write', (event, args: any[]) => {
      // console.log('[main.ts/data] args =', args);
      const arg = args[0];
      const terminal = arg && arg.uid && terminals.get(arg.uid);
      if (terminal) {
        terminal.write(arg.data);
      }
    });

    ipcMain.on('terminal resize', (event, args: any[]) => {
      const { uid, cols, rows } = args[0] !== null && args[0] !== undefined ? args[0] : { uid: undefined, cols: undefined, rows: undefined};
      // 연결이 끊긴 터미널은 목록에서 빠지지만 탭은 남아 있어 resize 가 올 수 있다
      terminals.get(uid)?.resize(cols, rows);
    });

    ipcMain.on('terminal close', (event, args: any[]) => {
      const { uid } = args[0] !== null && args[0] !== undefined ? args[0] : { uid: undefined };
      const t = terminals.get(uid);
      if (t) { t.destroy(); terminals.delete(uid); }
    });

    function helper(obj: BrowserWindow | NodeJS.Process, type: string, val: string) {
      if (obj[val]) {
        // console.log(typeof obj[val]);
        if (type == 'function')
          return obj[val]();
        else if (type == 'property')
          return obj[val];
      }
      return null;
    }

    ipcMain.handle('window get', (event, args: any[]) => {
      if (args.length > 1) {
        const [ type, value ] = args;
        return helper(this.browserWindow, type, value);
      }
      return null;
    });

    ipcMain.handle('process get', (event, args: any[]) => {
      if (args.length > 1) {
        const [ type, value ] = args;
        return helper(process, type, value);
      }
      return null;
    });

    ipcMain.on('window fn', (event, args: any[]) => {
      // const arg = args[0];
      const [ who, fn ] = args;
      // console.log(typeof this[who][fn]);

      if (this[who] && this[who][fn] && typeof this[who][fn] == 'function') {
        this[who][fn]();
      }
    });

    function createMenu(event: IpcMainEvent, items : SerializableContextMenuItem[], onClickChannel: string): Menu {
      const menu = new Menu();

      items.forEach(item => {
        let menuitem: MenuItem;

        // Separator
        if (item.type === 'separator') {
          menuitem = new MenuItem({
            type: item.type,
          });
        }

        // Sub Menu
        else if (Array.isArray(item.submenu)) {
          menuitem = new MenuItem({
            submenu: createMenu(event, item.submenu, onClickChannel),
            label: item.label
          });
        }

        // Normal Menu Item
        else {
          menuitem = new MenuItem({
            label: item.label,
            type: item.type,
            accelerator: item.accelerator,
            checked: item.checked,
            enabled: item.enabled,
            visible: item.visible,
            click: (menuItem, win, contextMenuEvent) => event.sender.send(onClickChannel, item.id, contextMenuEvent)
          });
        }

        menu.append(menuitem);
      });

      return menu;
    }

    ipcMain.on('contextmenu', (event, args: any[]) => {
      // (event, contextMenuId, items, onClick, options) => {
      const [ contextMenuId, items, onClickChannel, options ] = args;

      const menu = createMenu(event, items, onClickChannel);
      menu.popup({
        x: options ? options.x : undefined,
        y: options ? options.y : undefined,
        callback: () => {
          // console.log('menu popup callback is called ..');
          if (menu) {
            event.sender.send('contextmenu close', contextMenuId);
          }
        }
      });
    });

    /*
    ipcMain.handle('menu get', (event, args: any[]) => {
      // return serialized menu n install handler

      function createItem(item: MenuItemConstructorOptions
        // , processedItems: MenuItemConstructorOptions[]
      ): SerializableMenuItem {
        const serializableItem: SerializableMenuItem = {
          id: item.id,
          commandId: item.appCommandId,
          label: item.label,
          type: item.type,
          accelerator: item.accelerator,
          checked: item.checked,
          enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
          visible: typeof item.visible === 'boolean' ? item.visible : true,
          clickable: item.click ? true : false,
        }

        // Submenu
        if (Array.isArray(item.submenu)) {
          serializableItem.submenu = item.submenu.map(submenuItem => createItem(submenuItem));
        }

        return serializableItem;
      }

      const template = self.menubar.getTemplate();
      return template
        .filter(item => item.id !== 'application')
        .map(item => createItem(item));
    });
    //*/

    // renderer의 MenuRegistry가 resolve 한 메뉴로 네이티브 메뉴를 다시 만든다.
    ipcMain.on('menubar update', (event, args: any[]) => {
      const [ menu ] = args as [ SerializableMenuItem[] ];
      self.menubar.update(menu);
    });

    // clipboard
    // Note. renderer는 contextIsolation 때문에 electron의 clipboard를 직접 쓸 수 없다.
    ipcMain.handle('clipboard read text', () => clipboard.readText());

    ipcMain.on('clipboard write text', (event, args: any[]) => {
      const [ text ] = args;
      if (typeof text === 'string') clipboard.writeText(text);
    });

    ipcMain.handle('get package json', (event, args: any[]) => {
      const [] = args;
      const packageJsonPath = path.join(app.getAppPath(), 'package.json');
      try {
        const data = fs.readFileSync(packageJsonPath, 'utf8');
        const packageJson = JSON.parse(data);
        console.log(packageJson.version);
        return packageJson;
      } catch (err) {
        console.error("파일을 읽는 중 오류가 발생했습니다:", err);
      }
      return null;
    });

    /* function getDb(): PotDb {
      const dir = path.join(app.getPath('userData'), 'potdb');
      return new PotDb(dir);
    }

    const dir = path.join(app.getPath('userData'), 'potdb');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (!fs.existsSync(path.join(dir, 'dict', 'cfg.json'))) {
      const db = getDb();
      const update = await db.dict.cfg.update(default_configs);
    }

    ipcMain.handle('config all', async (event, args: any[]) => {
      const db = getDb();
      const saved: ConfigsType = await db.dict.cfg.all();
      // console.log('saved =', saved);
      return { ...default_configs, ...saved};
    });

    ipcMain.handle('config get', (event, args: any[]) => {
      const db = getDb();
      const [ key ] = args;
      return db.dict.cfg.get(key, default_configs[key]);
    });

    ipcMain.handle('config set', async (event, args: any[]) => {
      const db = getDb();
      const [ key, val ] = args;
      await db.dict.cfg.set(key, val);
    });

    ipcMain.handle('config update', async (event, args: any[]) => {
      const db = getDb();
      const [ data ] = args;
      const old: ConfigsType = await db.dict.cfg.all();
      // console.log('old =', old);
      const _new = { ...old, ...data };
      // console.log('_new =', _new);
      const update = await db.dict.cfg.update(_new);
      // console.log('update =', update);
    }); */

    ipcMain.on('app quit ready', (event, data) => {
      console.log('렌더러로부터 받은 최종 데이터:', data);

      // 여기서 파일 저장 등 무거운 비동기 작업 처리 가능
      // 예: fs.writeFileSync('config.json', JSON.stringify(data));
      this.ipcDisposables.dispose();

      // 4. 할 일이 끝났으므로 플래그를 true로 바꾸고 앱을 진짜 종료합니다.
      isReadyToQuit = true;
      if (installUpdateOnQuit) {
        // 렌더러 정리가 끝난 뒤에 설치를 시작한다. (조용히 설치하고 다시 실행)
        autoUpdater.quitAndInstall(true, true);
      } else {
        app.quit();
      }
    });
  }

  createWindow = async () => {
    if (this.isDebug) {
      await this.installExtensions();
    }

    // set services
    const environmentService: EnvironmentService = setService(environmentServiceId, new MainEnvironmentService());
    const fileService: FileService = setService(fileServiceId, new MainFileService());

    const storageService: StorageService = setService(storageServiceId, new MainStorageService(environmentService, fileService));
    const configurationService: ConfigurationService = setService(configurationServiceId, new MainConfigurationService(environmentService, fileService));
    this._register(configurationService.onDidChangeConfiguration((change: ConfigurationChangeEvent) => {
      if (this.browserWindow) {
        // 이벤트 객체에는 함수가 있어 IPC로 복제할 수 없으므로 키 목록만 보낸다.
        this.browserWindow.webContents.send('configuration changed', serializeChangeEvent(change));
      }
      if (change.affectsConfiguration('locale')) {
        syncAppleLanguages();
        this.promptRestartForLocale();
      }
    }));
    const userKeybindingsService: UserKeybindingsService = setService(userKeybindingsServiceId, new MainUserKeybindingsService(environmentService, fileService));
    this._register(userKeybindingsService.onDidChange(() => {
      this.browserWindow?.webContents.send('keybindings changed');
    }));
    const appService = setService(appServiceId, new AppService(environmentService, fileService));
    // 세션 폴더가 바뀌면 (앱 밖에서 바꾼 것 포함) renderer 가 목록을 다시 읽게 한다
    this._register(appService.watchSessionsDir(() => {
      this.browserWindow?.webContents.send('sessions changed');
    }));
    const dialogService = setService(dialogServiceId, new MainDialogService());
    const exportService = new ExportService(environmentService, fileService, storageService, appService, app.getVersion());
    const importService = new ImportService(environmentService, fileService, appService, () => configurationService.reload());

    // 확인은 자동, 내려받기는 사용자가 팝업에서 설치를 고를 때만 한다. (UpdateService 참고)
    // mac 은 서명이 없어 자동 설치가 불가능하므로 릴리스 페이지를 연다.
    const autoInstall = process.platform === 'win32' || process.platform === 'linux';
    log.transports.file.level = 'info';
    autoUpdater.logger = log;
    autoUpdater.autoDownload = false;
    // 내려받은 뒤 "다음 종료 시 설치"를 고르면 종료할 때 설치된다.
    autoUpdater.autoInstallOnAppQuit = autoInstall;
    autoUpdater.forceDevUpdateConfig = !app.isPackaged;
    // 내려받는 동안 작업 표시줄/Dock 아이콘에 진행률을 보여준다.
    autoUpdater.on('download-progress', progress => this.browserWindow?.setProgressBar(progress.percent / 100));
    autoUpdater.on('update-downloaded', () => this.browserWindow?.setProgressBar(-1));
    autoUpdater.on('error', () => this.browserWindow?.setProgressBar(-1));

    const currentVersion = (!app.isPackaged && process.env.CROSSTERM_UPDATE_CURRENT_VERSION) || app.getVersion();
    const updateService = new UpdateService({
      updater: autoUpdater,
      currentVersion,
      openExternal: url => shell.openExternal(url),
      autoInstall,
      quitAndInstall: () => {
        // 바로 설치하지 않고 평소 종료 흐름(before-quit -> 렌더러 정리)을 거친다. ('app quit ready' 참고)
        installUpdateOnQuit = true;
        app.quit();
      },
      getWindow: () => this.browserWindow ?? undefined,
    }, storageService, configurationService, dialogService);

    // expose services to render
    for (const channel of [
      new FileServiceChannel(fileService),
      new StorageServiceChannel(storageService),
      new ConfigurationServiceChannel(configurationService),
      new UserKeybindingsServiceChannel(userKeybindingsService),
      new AppServiceChannel(appService),
      new DialogServiceChannel(dialogService),
      new ExportServiceChannel(exportService),
      new ImportServiceChannel(importService),
      new UpdateServiceChannel(updateService),
    ]) {
      this.ipcDisposables.add(registerIpcChannel(channel));
    }

    await this.installIpc();

    const { x, y, width, height } = await this.getWindowSize();

    const MENUBAR_HEIGHT = 34;
    const MACOS_TRAFFIC_LIGHTS_HEIGHT = 16;

    this.browserWindow = new BrowserWindow({
      // show: false,
      // width: 1024, height: 728,
      titleBarStyle: 'hidden',
      titleBarOverlay: process.platform === 'darwin',
      trafficLightPosition: {
        x: 20,
        y: (MENUBAR_HEIGHT - MACOS_TRAFFIC_LIGHTS_HEIGHT) / 2,
      },

      x, y, width, height,
      minWidth: 800,
      minHeight: 600,

      icon: utils.getAssetPath('icon.png'),
      webPreferences: {
        additionalArguments: [`${localeArgPrefix}${getLocale()}`],
        preload: app.isPackaged
          ? path.join(__dirname, 'preload.js')
          : path.join(__dirname, '../../.erb/dll/preload.js'),
      },
    });
    this.browserWindow.loadURL(utils.resolveHtmlPath('index.html'));

    this.browserWindow.on('ready-to-show', () => {
      if (!this.browserWindow) {
        throw new Error('"mainWindow" is not defined');
      }
      if (process.env.START_MINIMIZED) {
        this.browserWindow.minimize();
      } else {
        this.browserWindow.show();
      }
    });

    this.browserWindow.on('close', (event) => {
      console.log('close event is called ..');

      /* if (!isReadyToQuit) {
        event.preventDefault();
        this.browserWindow.webContents.send('app quit request');
      } */
    });

    this.browserWindow.on('closed', () => {
      console.log('closed event is called ..');
      this.browserWindow = null;
    });

    this.browserWindow.on('maximize', () => {
      this.browserWindow.webContents.send('window state changed', { isMaximized: true });
    });

    this.browserWindow.on('unmaximize', () => {
      this.browserWindow.webContents.send('window state changed', { isMaximized: false });
    });

    // const menuBuilder = new MenuBuilder(this.browserWindow);
    // menuBuilder.buildMenu();

    const menubar = this.menubar = new Menubar(this.browserWindow);
    menubar.install();

    // Open urls in the user's browser
    this.browserWindow.webContents.setWindowOpenHandler((edata) => {
      shell.openExternal(edata.url);
      return { action: 'deny' };
    });

    // 창이 뜬 뒤 조용히 새 버전을 확인한다. (새 버전이 있을 때만 팝업)
    setTimeout(() => updateService.checkOnStartup(), 5000);
  }

  /**
   * 언어는 시작할 때 한 번만 정해지므로(메뉴 등은 모듈 로드 시점에 번역된다) 바꾸면 재시작해야 한다.
   */
  promptRestartForLocale = async () => {
    const { response } = await dialog.showMessageBox(this.browserWindow, {
      type: 'info',
      message: localize('nls.restartRequired', 'A restart is required for the language change to take effect.'),
      buttons: [
        localize('nls.restartNow', 'Restart Now'),
        localize('nls.later', 'Later'),
      ],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      app.relaunch();
      app.quit();
    }
  }
}

/**
 * Add event listeners...
 */

app.on('window-all-closed', () => {
  // Respect the OSX convention of having the application in memory even
  // after all windows have been closed
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

let isReadyToQuit: boolean = false;
/** 종료 준비가 끝나면 내려받은 업데이트를 설치한다. (UpdateService.quitAndInstall) */
let installUpdateOnQuit: boolean = false;

app.on('before-quit', (event) => {
  console.log('before-quit is called ..');
  if (!isReadyToQuit) {
    // 1. 이미 데이터 저장이 끝난 게 아니라면, 앱 전체 종료를 일단 '취소'합니다.
    event.preventDefault();

    // 2. 렌더러에게 데이터를 정리하라고 이벤트를 보냅니다.
    if (mainWindow && mainWindow.browserWindow && !mainWindow.browserWindow.isDestroyed()) {
      mainWindow.browserWindow.webContents.send('app quit request');
    } else {
      // 만약 창이 이미 없는 상태라면 바로 종료
      isReadyToQuit = true;
      app.quit();
    }
  }
});

export const mainWindow = new MainWindow();

// app ready 전에 걸어야 Chromium 로케일에 반영된다.
configureLocaleSwitch();

app
  .whenReady()
  .then(() => {
    // electron-debug가 mac에서 DevTools를 Command+Alt+I에 걸어둔다.
    // 브로드캐스트 토글(⌘⌥I)과 같은 키라 개발 모드에서 둘이 같이 발동하므로 그 등록만 뗀다.
    // (electron-localshortcut은 preventDefault를 하지 않아, 키는 렌더러까지 그대로 올라간다)
    //
    // 시점이 중요하다. electron-debug도 `await app.whenReady()` 뒤에 등록하므로,
    // 생성자에서 바로 부르면 아직 등록 전이라 아무것도 지우지 못한다.
    // setImmediate로 미뤄서 microtask가 다 빠진 뒤 = 그쪽 등록이 끝난 뒤에 풀리게 한다.
    // DevTools는 F12 / ⌘⇧C 로 계속 열 수 있다.
    if (mainWindow.isDebug) {
      setImmediate(() => {
        require('electron-localshortcut').unregister('Command+Alt+I');
      });
    }

    // 메뉴(Menubar) 등이 만들어지기 전에 정해야 한다.
    setLocale(resolveAppLocale());

    // 개발 모드는 node_modules의 Electron.app을 그대로 실행하므로 Dock에 Electron 기본 아이콘이 나온다.
    // 패키징한 앱과 같은 아이콘이 보이도록 바꿔 둔다. (패키징한 앱은 icon.icns를 쓴다)
    if (process.platform === 'darwin' && !app.isPackaged) {
      app.dock?.setIcon(utils.getAssetPath('icon-mac.png'));
    }

    mainWindow.createWindow();
    app.on('activate', () => {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      // TODO: if (mainWindow === null) mainWindow.createWindow();
    });
  })
  .catch (console.log);
