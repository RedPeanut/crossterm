/**
 * 개발 모드 mac 메뉴바의 앱 이름을 productName으로 바꾼다. (postinstall에서 실행)
 *
 * 개발 모드는 node_modules/electron/dist/Electron.app을 그대로 실행한다.
 * mac 메뉴바의 굵은 앱 이름은 실행 중인 번들의 Info.plist(CFBundleName)에서 오므로
 * 코드(app.setName)로는 바꿀 수 없고, 그 파일을 직접 고쳐야 한다.
 *
 * Info.plist는 코드 서명에 포함되므로 고치면 서명이 깨진다. (Apple Silicon에서는 실행이 막힐 수 있다)
 * 그래서 원래 서명이 있던 번들이면 고친 뒤 ad-hoc으로 다시 서명한다.
 *
 * electron을 다시 설치하면 원래대로 돌아가므로 postinstall에서 매번 실행한다.
 * 패키징한 앱은 electron-builder가 productName으로 만들므로 이 스크립트와 무관하다.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PLIST_BUDDY = '/usr/libexec/PlistBuddy';

/** 번들에 코드 서명이 있는지. (유효한지와 무관하게 서명 자체가 있으면 참) */
function isSigned(appPath) {
  try {
    execFileSync('codesign', ['--display', appPath], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function main() {
  if (process.platform !== 'darwin') {
    return;
  }

  const { productName } = require('../../package.json');

  // require('electron')은 node에서 실행 파일 경로를 돌려준다. (.../Electron.app/Contents/MacOS/Electron)
  const appPath = path.resolve(require('electron'), '../../..');
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plist)) {
    console.warn(`set-dev-app-name: ${plist} 가 없어 건너뜁니다.`);
    return;
  }

  const read = (key) => {
    try {
      return execFileSync(PLIST_BUDDY, ['-c', `Print :${key}`, plist], { encoding: 'utf8' }).trim();
    } catch {
      return undefined;
    }
  };

  const keys = ['CFBundleName', 'CFBundleDisplayName'];
  if (keys.every((key) => read(key) === productName)) {
    return;
  }

  const wasSigned = isSigned(appPath);

  for (const key of keys) {
    const command = read(key) === undefined ? `Add :${key} string ${productName}` : `Set :${key} ${productName}`;
    execFileSync(PLIST_BUDDY, ['-c', command, plist]);
  }

  // 원래 서명이 없던 번들(Intel용 배포본 등)은 그대로 실행되므로 다시 서명하지 않는다.
  if (wasSigned) {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'ignore' });
  }

  console.log(`set-dev-app-name: 개발 모드 앱 이름을 '${productName}'(으)로 바꿨습니다.`);
}

main();
