/** The projects in the credits, in order. Their names live only here, so the tests can tell a credit from a leftover. */
export const PROJECTS = [
  { id: 'harness', name: 'Munder Difflin', license: 'MIT', url: 'https://github.com/HarnessMD/munder-difflin' },
  { id: 'floor', name: 'the-office', license: 'ISC', url: 'https://github.com/shahar061/the-office' },
  { id: 'ours', name: 'Office Species', license: 'MIT', url: 'https://github.com/ginstrom/office-species' }
] as const;

/** For the text that mentions them. */
export const NAMES = { harness: PROJECTS[0].name, floor: PROJECTS[1].name };

/** Packages whose licences the page shows in full. `source` is where their code can be had, which the MPL requires. */
export const PACKAGES = [
  { name: '@peculiar/x509', license: 'MIT', source: 'https://github.com/PeculiarVentures/x509' },
  { name: '@peculiar/asn1-x509', license: 'MIT', source: 'https://github.com/PeculiarVentures/asn1-schema' },
  { name: '@peculiar/asn1-schema', license: 'MIT', source: 'https://github.com/PeculiarVentures/asn1-schema' },
  { name: 'reflect-metadata', license: 'Apache-2.0', source: 'https://github.com/rbuckton/reflect-metadata' },
  { name: 'web-push', license: 'MPL-2.0', source: 'https://github.com/web-push-libs/web-push/tree/v4.0.0' },
  { name: 'qrcode', license: 'MIT', source: 'https://github.com/soldair/node-qrcode' },
  { name: 'jsqr', license: 'Apache-2.0', source: 'https://github.com/cozmo/jsQR' }
] as const;
