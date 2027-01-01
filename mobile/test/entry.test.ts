/** @jest-environment node */
// The entry for a code's text never gets into a staging or production build: Metro has nothing of it to bundle.
import path from 'node:path';

jest.mock('../../tools/phone-texts.cjs', () => ({ write: () => undefined }));
jest.mock('../../tools/mobile-licenses.cjs', () => ({ write: () => undefined }));
jest.mock('expo/metro-config', () => ({ getDefaultConfig: () => ({ resolver: {} }) }));

const asked = process.env.APP_VARIANT;
afterEach(() => { if (asked === undefined) delete process.env.APP_VARIANT; else process.env.APP_VARIANT = asked; });

function resolved(variant: string | undefined, name: string): unknown {
  if (variant === undefined) delete process.env.APP_VARIANT; else process.env.APP_VARIANT = variant;
  let found: unknown;
  jest.isolateModules(() => {
    const { resolver } = require('../metro.config.js');
    found = resolver.resolveRequest({ originModulePath: path.join(__dirname, '../index.ts'), resolveRequest: () => 'the real one' }, name, 'ios');
  });
  return found;
}

test.each([undefined, 'staging', 'production', 'Development', ''])('APP_VARIANT=%s has the empty one in its place', (variant) => {
  for (const name of ['./src/dev/entry', '../dev/entry', './entry/../dev/entry.tsx']) {
    expect(resolved(variant, name)).toEqual({ type: 'sourceFile', filePath: path.join(__dirname, '../src/dev/none.ts') });
  }
  expect(resolved(variant, './src/follow')).toBe('the real one');
});

test('a development build has it', () => expect(resolved('development', './src/dev/entry')).toBe('the real one'));
