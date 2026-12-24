'use strict';
// electron-builder `afterSign` hook. Apple silicon won't open an app with no
// signature, and merging the two halves of a universal app breaks the ones they
// had. So a build that nobody signed gets an ad-hoc signature, which names no one.
// Gatekeeper still asks the first time. A signed build goes on to be notarized.
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const notarize = require('./notarize.cjs').default;

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  if (spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status === 0) return notarize(context);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--entitlements', path.join(__dirname, 'entitlements.mac.plist'), app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('  • signed ad hoc: no identity was given');
};
