'use strict';

// src/core/paths.ts throws until the host calls setOfficePaths(). Electron's host
// does it in src/main/electronPaths.ts; a test that loads config.ts or a store
// through load-ts.cjs has no host, so it registers a throwaway userData folder here.
// load-ts.cjs caches modules by file, so config.ts sees the same registration.
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const repoRoot = path.resolve(__dirname, '..');

module.exports = function useOfficePaths(userData) {
  // The app makes this at start, before any store writes.
  fs.mkdirSync(path.join(userData, 'data'), { recursive: true });
  loadTs('src/core/paths.ts').setOfficePaths({
    userData: () => userData,
    logs: () => path.join(userData, 'logs'),
    bundled: (name) => path.join(repoRoot, 'resources', name)
  });
};
