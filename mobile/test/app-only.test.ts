import fs from 'node:fs';
import path from 'node:path';

const mobile = path.join(__dirname, '..');
const FILES = ['', '.ts', '.tsx', '.json', '/index.ts', '/index.tsx'];

/** Every file of ours that a build with this entry carries. Metro packs what is named in an import or a require. */
function carried(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  if (!/\.tsx?$/.test(entry)) return seen;
  for (const [, name] of fs.readFileSync(entry, 'utf8').matchAll(/(?:\bfrom|\bimport|\brequire\(|\bimport\()\s*['"](\.[^'"]*)['"]/g)) {
    const at = path.resolve(path.dirname(entry), name);
    const file = FILES.map((end) => at + end).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    // A file that isn't there is the typecheck's to find, and a JSON file may not have been made yet.
    if (file) carried(file, seen);
  }
  return seen;
}
const ours = (entry: string): string[] => [...carried(path.join(mobile, entry))].map((f) => path.relative(mobile, f));

test('the app carries nothing from the tests, so none of the screens for device runs', () => {
  const files = ours('index.ts');
  expect(files).toEqual(expect.arrayContaining(['App.tsx', 'src/screens/Placeholder.tsx']));
  expect(files.filter((f) => /^(test|phase1)\//.test(f))).toEqual([]);
  // The pages on their own too, until App.tsx shows them.
  expect(ours('src/screens/OfficePages.tsx').filter((f) => /^(test|phase1)\//.test(f))).toEqual([]);
  // The walk does follow imports out of test/.
  expect(ours('test/device/PagesCheck.tsx')).toEqual(expect.arrayContaining(['test/device/PagesCheck.tsx', 'src/screens/Home.tsx', 'src/parts/Page.tsx']));
});
