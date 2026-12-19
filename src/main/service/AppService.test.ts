import fs from 'fs';
import os from 'os';
import path from 'path';
import { EnvironmentService } from "../../common/service/EnvironmentService";
import { AppService } from "./AppService";
import { MainFileService } from "./MainFileService";

describe('#AppService', function() {

  let userDataPath: string;

  beforeEach(function() {
    // fs.mkdtempSync(path.join(os.tmpdir(), 'crossterm'));
    userDataPath = path.join(os.homedir(), 'Library/Application Support', 'crossterm');
  });

  afterEach(function() {
    // fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('default ', async function() {
    const environmentService: EnvironmentService = { userDataPath };
    const fileService = new MainFileService();
    const appService = new AppService(environmentService, fileService);

    const resultList = await appService.readSessionsDir();
    console.log(resultList);
  });

  describe('watchSessionsDir', function() {

    let tmpDir: string;
    let sessionsDir: string;
    let appService: AppService;

    beforeEach(function() {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossterm-watch-'));
      appService = new AppService({ userDataPath: tmpDir }, new MainFileService());
      sessionsDir = appService.getSessionsDir();
    });

    afterEach(function() {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    it('creates the sessions dir and fires once for a burst of changes in sub folders', async function() {
      let count = 0;
      const watcher = appService.watchSessionsDir(() => count++, 50);
      try {
        // fs.watch 가 붙을 때까지. macOS 는 방금 만든 세션 폴더의 생성 이벤트가 뒤늦게 올 수 있어 세지 않는다
        await wait(300);
        count = 0;
        fs.mkdirSync(path.join(sessionsDir, 'group'));
        fs.writeFileSync(path.join(sessionsDir, 'group', 'a'), '{}');
        fs.writeFileSync(path.join(sessionsDir, 'b'), '{}');
        await wait(400);
        expect(count).toBe(1);
      } finally {
        watcher.dispose();
      }
    });

    it('ignores files hidden from the list and stops after dispose', async function() {
      let count = 0;
      const watcher = appService.watchSessionsDir(() => count++, 50);
      await wait(300);
      count = 0;
      fs.writeFileSync(path.join(sessionsDir, '.DS_Store'), '');
      await wait(300);
      watcher.dispose();
      fs.writeFileSync(path.join(sessionsDir, 'c'), '{}');
      await wait(300);
      expect(count).toBe(0);
    });
  });
});
