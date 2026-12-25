/**
 * 앱 아이콘 생성 스크립트. (npm run build:icons)
 *
 * .erb/icon/ 의 원본 SVG 3종에서 assets/ 의 아이콘을 모두 다시 만든다.
 *   - icon-mac.svg   : mac 표준 여백(1024 캔버스 안 824 둥근 사각형). icon.icns, icon-mac.png(개발 모드 Dock), assets/icon.svg
 *   - icon-full.svg  : 여백을 줄인 버전. Windows/Linux 48px 이상, icon.png
 *   - icon-small.svg : 획을 굵게 하고 캔버스를 꽉 채운 버전. Windows/Linux 32px 이하
 *
 * 필요 도구: rsvg-convert (brew install librsvg), iconutil (macOS 기본). macOS에서만 실행한다.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const srcDir = path.join(root, '.erb/icon');
const assetsDir = path.join(root, 'assets');

const src = {
  mac: path.join(srcDir, 'icon-mac.svg'),
  full: path.join(srcDir, 'icon-full.svg'),
  small: path.join(srcDir, 'icon-small.svg'),
};

/** Windows/Linux 용 원본: 32px 이하는 small, 그보다 크면 full. */
const pickSource = (size) => (size <= 32 ? src.small : src.full);

function render(svg, size, out) {
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), svg, '-o', out]);
}

/** PNG 데이터를 그대로 담는 ICO 파일을 만든다. (Windows Vista 이상) */
function writeIco(pngs, out) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);

  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 = 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // height
    entry.writeUInt8(0, 2); // palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(entry);
  }

  fs.writeFileSync(out, Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]));
}

function main() {
  if (process.platform !== 'darwin') {
    console.error('build-icons: macOS에서만 실행할 수 있습니다. (iconutil 필요)');
    process.exit(1);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-icons-'));
  try {
    // Linux: assets/icons/<n>x<n>.png
    const linuxSizes = [16, 24, 32, 48, 64, 96, 128, 256, 512, 1024];
    for (const size of linuxSizes) {
      render(pickSource(size), size, path.join(assetsDir, 'icons', `${size}x${size}.png`));
    }

    // Windows: assets/icon.ico
    const icoSizes = [16, 24, 32, 48, 64, 128, 256];
    const pngs = icoSizes.map((size) => {
      const out = path.join(tmp, `ico-${size}.png`);
      render(pickSource(size), size, out);
      return { size, data: fs.readFileSync(out) };
    });
    writeIco(pngs, path.join(assetsDir, 'icon.ico'));

    // mac: assets/icon.icns
    const iconset = path.join(tmp, 'icon.iconset');
    fs.mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      render(src.mac, size, path.join(iconset, `icon_${size}x${size}.png`));
      render(src.mac, size * 2, path.join(iconset, `icon_${size}x${size}@2x.png`));
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(assetsDir, 'icon.icns')]);

    // 개발 모드 Dock 아이콘 (main에서 app.dock.setIcon으로 쓴다)
    render(src.mac, 512, path.join(assetsDir, 'icon-mac.png'));

    // BrowserWindow icon (Windows/Linux 창 아이콘) + 원본 사본
    render(src.full, 256, path.join(assetsDir, 'icon.png'));
    fs.copyFileSync(src.mac, path.join(assetsDir, 'icon.svg'));

    console.log('build-icons: assets/ 아이콘을 다시 만들었습니다.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
