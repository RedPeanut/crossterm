/**
 * electron-builder afterPack hook: ad-hoc sign the macOS app bundle.
 *
 * No Apple Developer ID is used, so electron-builder signing is disabled
 * (mac.identity = null). Without a complete bundle signature, Apple Silicon
 * Macs report a downloaded app as "damaged" and Control+click cannot bypass it.
 * An ad-hoc signature (codesign --sign -) makes Gatekeeper show the
 * "unidentified developer" prompt instead, which the user can allow.
 *
 * Hardened runtime is intentionally NOT enabled: its library validation would
 * refuse to load ad-hoc signed native modules (*.node), which have no Team ID.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MACHO_MAGICS = new Set([
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, // thin Mach-O
  0xcafebabe, 0xbebafeca, // fat (universal) Mach-O
]);

function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4);
    if (fs.readSync(fd, buf, 0, 4, 0) < 4) {
      return false;
    }
    return MACHO_MAGICS.has(buf.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
}

function collectMachO(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      collectMachO(full, out);
    } else if (entry.isFile() && isMachO(full)) {
      out.push(full);
    }
  }
  return out;
}

function codesign(target) {
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', target], { stdio: 'inherit' });
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);

  // 1. Loose native binaries outside nested bundles (e.g. app.asar.unpacked/**/*.node).
  //    codesign --deep only handles nested bundles, not these.
  const resources = path.join(appPath, 'Contents', 'Resources');
  for (const file of collectMachO(resources, [])) {
    codesign(file);
  }

  // 2. Nested bundles (Frameworks, Helper apps) and the app itself.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appPath], { stdio: 'inherit' });

  // 3. Fail the build if the resulting signature is not valid.
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { stdio: 'inherit' });
  console.log(`  • ad-hoc signed ${appPath}`);
};
