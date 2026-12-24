/** The projects in the credits, in order. Their names live only here, so the tests can tell a credit from a leftover. */
export const PROJECTS = [
  { id: 'harness', name: 'Munder Difflin', license: 'MIT', url: 'https://github.com/HarnessMD/munder-difflin' },
  { id: 'floor', name: 'the-office', license: 'ISC', url: 'https://github.com/shahar061/the-office' },
  { id: 'ours', name: 'Office Species', license: 'MIT', url: 'https://github.com/ginstrom/office-species' }
] as const;

/** For the text that mentions them. */
export const NAMES = { harness: PROJECTS[0].name, floor: PROJECTS[1].name };
