const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

// The texts the app imports, cut from src/locales. Here, so that every bundle, a release one too, has today's.
require('../tools/phone-texts.cjs').write();
// The licenses the app shows.
require('../tools/mobile-licenses.cjs').write();

const config = getDefaultConfig(__dirname);
// The app shares src/shared with the desktop. Packages always come from here, never from the desktop's node_modules.
config.watchFolders = [path.resolve(__dirname, '../src/shared')];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
config.resolver.disableHierarchicalLookup = false;
const own = ['@noble/ciphers', '@noble/curves', '@noble/hashes', 'salty-crypto'];
config.resolver.resolveRequest = (context, name, platform) =>
  context.resolveRequest(
    own.some((p) => name === p || name.startsWith(`${p}/`)) && !context.originModulePath.includes('node_modules')
      ? { ...context, originModulePath: path.join(__dirname, 'index.ts') }
      : context,
    name, platform);
module.exports = config;
