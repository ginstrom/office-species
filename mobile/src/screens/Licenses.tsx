/** The licenses of the app, of its art and of every package in it, from the list that tools/mobile-licenses.cjs writes. */
import { useNavigation, type RouteProp } from '@react-navigation/native';
import { memo, useCallback, useMemo } from 'react';
import { Page, Row, type Item } from '../parts/Page';
import { Words } from '../parts/words';
import type { Navigation, Pages } from './routes';

interface License { name: string; version?: string; license: string; author?: string; notices: number[] }
interface Entry extends Item { entry: License }

let read: { entries: Entry[]; byKey: Map<string, License>; notices: string[] } | null = null;
/** Read when it is first asked for: it is 400 KB, which a start shouldn't wait for. */
function licenses(): NonNullable<typeof read> {
  if (!read) {
    const { own, packages, notices } = require('../generated/licenses.json') as { own: License[]; packages: License[]; notices: string[] };
    const entries = [...own, ...packages].map((entry) => ({ key: `${entry.name}@${entry.version ?? ''}`, entry }));
    read = { entries, byKey: new Map(entries.map(({ key, entry }) => [key, entry])), notices };
  }
  return read;
}

const titleOf = ({ name, version }: License): string => (version ? `${name} ${version}` : name);
const byOf = ({ license, author }: License): string => (author ? `${license}, ${author}` : license);

const Entry = memo(function Entry({ id, entry }: { id: string; entry: License }) {
  const navigation = useNavigation<Navigation>();
  return <Row lines={[{ text: titleOf(entry) }, { text: byOf(entry), kind: 'quiet' }]} open={() => navigation.navigate('License', { id })} />;
});
const drawEntry = ({ key, entry }: Entry) => <Entry id={key} entry={entry} />;

export function LicensesPage() {
  return <Page fixed items={licenses().entries} render={drawEntry} />;
}

interface Paragraph extends Item { text?: string }

/** By paragraph: one is some 18,000 letters, too many for a single text. */
export function LicensePage({ route: { params: { id } } }: { route: RouteProp<Pages, 'License'> }) {
  const entry = licenses().byKey.get(id);
  const items = useMemo<Paragraph[]>(() => [{ key: 'top' }, ...(entry?.notices ?? []).flatMap((n) => (
    licenses().notices[n].split(/\n[ \t]*\n/).map((text, i) => ({ key: `${n} ${i}`, text }))))], [entry]);
  const render = useCallback(({ text }: Paragraph) => (text !== undefined ? <Words kind="quiet" copy>{text}</Words>
    : entry ? <><Words kind="title">{titleOf(entry)}</Words><Words>{byOf(entry)}</Words></> : null), [entry]);
  return <Page fixed items={items} render={render} />;
}
