'use strict';
// The app never has expo-updates, and asks for exact versions only (C-LIBRARIES).
//
//   node tools/check-mobile-package.cjs [mobile]
const fs = require('node:fs');
const path = require('node:path');

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'];
const BANNED = ['expo-updates'];
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

function problems(pkg, lock) {
  const found = [];
  // overrides nest: { a: { b: "1.0.0" } }
  const walk = (section, specs) => {
    for (const [name, spec] of Object.entries(specs ?? {})) {
      if (typeof spec === 'object') walk(section, spec);
      else if (BANNED.includes(name)) found.push(`package.json ${section}: ${name} may never be in the app`);
      else if (!EXACT.test(spec)) found.push(`package.json ${section}: "${name}": "${spec}" isn't one exact version`);
    }
  };
  for (const section of SECTIONS) walk(section, pkg[section]);
  for (const key of Object.keys(lock.packages ?? {})) {
    const name = key.split('node_modules/').pop();
    if (BANNED.includes(name)) found.push(`package-lock.json ${key}: ${name} may never be in the app`);
  }
  // Asked for directly, it is in both files: once is enough.
  return found.some((p) => p.startsWith('package.json') && p.includes('never'))
    ? found.filter((p) => !p.startsWith('package-lock.json'))
    : found;
}

module.exports = { problems };

if (require.main === module) {
  const dir = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'mobile'));
  const json = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const found = problems(json('package.json'), json('package-lock.json'));
  for (const problem of found) console.error(problem);
  if (found.length) process.exitCode = 1;
  else console.log('The app\'s packages: exact versions, and nothing it may not have.');
}
