'use strict';
// The app never has expo-updates, a development client, analytics or crash reporting. It asks for exact
// versions only, and takes packages from the npm registry only (C-LIBRARIES).
//
//   node tools/check-mobile-package.cjs [mobile]
const fs = require('node:fs');
const path = require('node:path');

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'];
/** Code that arrives after the store's review, a development client, and analytics and crash reporting (C-LIBRARIES). */
const BANNED = [
  /^expo-updates$/,
  // Expo links a development dependency into release builds too, so not even as one.
  /^expo-dev-(client|launcher|menu)$/,
  /^(@sentry\/.+|sentry-expo|expo-insights|expo-observe)$/,
  /^@react-native-firebase\/(analytics|crashlytics|perf)$/,
  /^(firebase|@firebase\/(analytics|crashlytics|performance)|expo-firebase-analytics|react-native-google-analytics-bridge)$/,
  /^(@bugsnag\/|bugsnag-|@datadog\/|@segment\/|@amplitude\/|@newrelic\/|@instabug\/|@rollbar\/|appcenter|@embrace-io\/|@fullstory\/|@logrocket\/).*/,
  /^(amplitude-js|mixpanel|mixpanel-.+|posthog-.+|newrelic-.+|instabug-.+|rollbar|rollbar-.+|countly-.+|@countly\/.+)$/,
  /^(react-native-appsflyer|react-native-adjust|react-native-branch|@microsoft\/react-native-clarity|react-native-smartlook.*)$/
];
const banned = (name) => BANNED.some((pattern) => pattern.test(name ?? ''));
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** The app's own packages, in mobile/modules, by name. */
const LOCAL = ['key-level'];
const REGISTRY = /^https:\/\/registry\.npmjs\.org\/(?:((?:@[^/]+\/)?[^/]+)\/-\/)?/;
const isLocal = (name, folder) => LOCAL.includes(name) && folder === `modules/${name}`;

/** Why a lockfile entry didn't come from the registry, or null. */
function foreign(key, entry) {
  // One of ours: the link in node_modules, and the folder it points to.
  if (entry.link) return isLocal(key.split('node_modules/').pop(), entry.resolved) ? null : `is a link to ${entry.resolved}`;
  if (!key.startsWith('node_modules/')) return LOCAL.some((name) => key === `modules/${name}`) ? null : "is a folder, not a package";
  // It comes inside the archive of the package that holds it.
  if (entry.inBundle) return null;
  return REGISTRY.test(entry.resolved ?? '') ? null : `comes from ${entry.resolved ?? 'nowhere known'}, not the npm registry`;
}

function problems(pkg, lock) {
  const found = [];
  const asked = new Set();
  // overrides nest: { a: { b: "1.0.0" } }
  const walk = (section, specs) => {
    for (const [name, spec] of Object.entries(specs ?? {})) {
      if (typeof spec === 'object') walk(section, spec);
      else if (banned(name)) {
        asked.add(name);
        found.push(`package.json ${section}: ${name} may never be in the app`);
      } else if (!EXACT.test(spec) && !isLocal(name, spec.replace(/^file:(\.\/)?/, ''))) {
        found.push(`package.json ${section}: "${name}": "${spec}" isn't one exact version`);
      }
    }
  };
  for (const section of SECTIONS) walk(section, pkg[section]);
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key) continue;
    // Its folder, its own name when that is another one (an alias), and the name in its address.
    const names = [key.split('node_modules/').pop(), entry.name, REGISTRY.exec(entry.resolved ?? '')?.[1]];
    const refused = names.find(banned);
    // Asked for directly, it is in both files: once is enough.
    if (refused && !asked.has(refused)) found.push(`package-lock.json ${key}: ${refused} may never be in the app`);
    const why = foreign(key, entry);
    if (why) found.push(`package-lock.json ${key}: ${why}`);
  }
  return found;
}

module.exports = { problems };

if (require.main === module) {
  const dir = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'mobile'));
  const json = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const found = problems(json('package.json'), json('package-lock.json'));
  for (const problem of found) console.error(problem);
  if (found.length) process.exitCode = 1;
  else console.log('The app\'s packages: exact versions from the registry, and nothing it may not have.');
}
