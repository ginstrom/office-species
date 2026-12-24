'use strict';
// electron-builder `afterPack` hook: macOS takes the text of its privacy prompts
// from <language>.lproj/InfoPlist.strings, so each language's `native.permission`
// in src/locales goes there. The English in electron-builder.yml is what a
// computer in any other language gets.
const fs = require('node:fs');
const path = require('node:path');

const LOCALES = path.join(__dirname, '..', 'src', 'locales');

/** Every language that has them: [lproj name, file text]. */
function promptFiles(locales = LOCALES) {
  return fs.readdirSync(locales).flatMap((code) => {
    const file = path.join(locales, code, 'app.json');
    const prompts = fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).native?.permission;
    if (!prompts) return [];
    const text = Object.entries(prompts).map(([key, value]) => `${key} = ${JSON.stringify(value)};\n`).join('');
    return [[`${code.replace('-', '_')}.lproj`, text]];
  });
}

exports.promptFiles = promptFiles;
exports.default = async function permissionPrompts({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return;
  const resources = path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  for (const [folder, text] of promptFiles()) {
    fs.mkdirSync(path.join(resources, folder), { recursive: true });
    fs.writeFileSync(path.join(resources, folder, 'InfoPlist.strings'), text);
  }
};
