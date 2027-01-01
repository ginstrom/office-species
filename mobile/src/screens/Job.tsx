/** One job: how far it has got, what came of it, its pieces and its history. */
import { useNavigation, type RouteProp } from '@react-navigation/native';
import { memo, useCallback } from 'react';
import { View } from 'react-native';
import { nameOf } from '../../../src/shared/phoneClient/model';
import { flavorNow } from '../i18n';
import { useOffice } from '../office';
import { stateOf } from '../parts/held';
import { Notice, Page, Row } from '../parts/Page';
import { sizes } from '../parts/theme';
import { Said, Tag, useTime, useWords, Words } from '../parts/words';
import { Gone } from './Gone';
import { openPage, type Navigation, type Pages } from './routes';

type JobItem = { key: string } & ({ is: 'gone' | 'top' | 'history' } | { is: 'piece'; piece: string } | { is: 'event'; seq: number });
const GONE: JobItem[] = [{ key: 'gone', is: 'gone' }];

export function JobPage({ route: { params: { id } } }: { route: RouteProp<Pages, 'Job'> }) {
  const items = useOffice(useCallback(({ snapshot }): JobItem[] => {
    if (!snapshot) return [];
    const job = snapshot.jobs.find((j) => j.id === id);
    if (!job) return GONE;
    return [
      { key: 'top', is: 'top' }, ...job.pieces.map((p) => ({ key: `piece ${p.id}`, is: 'piece', piece: p.id }) as const),
      { key: 'history', is: 'history' }, ...job.events.map((e) => ({ key: `event ${e.seq}`, is: 'event', seq: e.seq }) as const)
    ];
  }, [id]));
  const render = useCallback((item: JobItem) => (
    item.is === 'gone' ? <Gone job /> : item.is === 'top' ? <Top id={id} /> : item.is === 'piece' ? <Piece id={id} piece={item.piece} />
      : item.is === 'event' ? <Event id={id} seq={item.seq} /> : <History />
  ), [id]);
  return <Page items={items} render={render} />;
}

const History = memo(function History() { return <Words kind="heading">{useWords()('jobs.history')}</Words>; });

const Top = memo(function Top({ id }: { id: string }) {
  const t = useWords();
  const navigation = useNavigation<Navigation>();
  const facts = useOffice(({ snapshot }) => {
    const job = snapshot?.jobs.find((j) => j.id === id);
    if (!snapshot || !job) return null;
    return {
      title: job.title || job.id, ...stateOf(job, snapshot), behind: job.behind?.job, cutOff: job.state === 'open' && !!job.stopped,
      asks: job.state === 'open' ? job.asks : undefined, bear: snapshot.agents.find((a) => a.bear)?.name ?? '',
      result: job.result, link: job.link, joined: job.joined
    };
  });
  if (!facts) return null;
  const { waits, approval, behind, asks, link } = facts;
  return (
    <>
      <Words kind="title" copy>{facts.title}</Words>
      <Tag>{t(facts.tag)}</Tag>
      {waits && <Notice><Words>{t(waits.key, waits.more)}</Words></Notice>}
      {approval && <Row lines={[{ text: t('phone.approval.open') }]} open={() => openPage(navigation, 'Approval', approval)} />}
      {behind && <Row lines={[{ text: t('phone.held.see') }]} open={() => openPage(navigation, 'Job', behind)} />}
      {facts.cutOff && <Words>{t('jobs.stopped.what')}</Words>}
      {asks && (
        <Notice>
          <Words>{t('phone.reply.line', { who: facts.bear })}</Words>
          {!!asks.text && <Said copy>{asks.text}</Said>}
          <Words kind="strong">{t('phone.app.answer')}</Words>
        </Notice>
      )}
      {!!facts.result && <Said copy>{facts.result}</Said>}
      {!!link && <Said kind="path" copy>{link}</Said>}
      {!!link && !/^https:\/\//i.test(link) && <Words kind="quiet">{t('phone.onComputer')}</Words>}
      {!!facts.joined && <Words>{t('jobs.joinedTo', { job: facts.joined })}</Words>}
    </>
  );
});

const Piece = memo(function Piece({ id, piece }: { id: string; piece: string }) {
  const t = useWords();
  const facts = useOffice(({ snapshot }) => {
    const job = snapshot?.jobs.find((j) => j.id === id);
    const found = job?.pieces.find((p) => p.id === piece);
    if (!snapshot || !job || !found) return null;
    const { title, owner, state, question, attempt } = found;
    const cutOff = job.stopped?.agents.includes(owner ?? '') && (state === 'assigned' || state === 'working');
    return {
      title, attempt, owner: nameOf(snapshot.agents, owner, job), character: snapshot.agents.find((a) => a.id === owner)?.character,
      tag: cutOff ? 'jobs.stopped.badge' : state === 'blocked' && question ? 'jobs.stage.question' : `jobs.piece.${state}`
    };
  });
  if (!facts) return null;
  return (
    <Row lines={[
      { text: facts.title, said: true }, { text: t(facts.tag), kind: 'tag' },
      facts.owner ? { text: facts.owner, kind: 'who', character: facts.character } : { text: t('jobs.nobody') },
      ...(facts.attempt > 1 ? [{ text: t('jobs.attempt', { count: facts.attempt }), kind: 'quiet' } as const] : [])
    ]} />
  );
});

const Event = memo(function Event({ id, seq }: { id: string; seq: number }) {
  const t = useWords();
  const time = useTime();
  const facts = useOffice(({ snapshot }) => {
    const job = snapshot?.jobs.find((j) => j.id === id);
    const event = job?.events.find((e) => e.seq === seq);
    return snapshot && job && event
      ? { at: event.at, kind: event.kind, who: nameOf(snapshot.agents, event.agent, job), what: job.pieces.find((p) => p.id === event.piece)?.title ?? '' } : null;
  });
  if (!facts) return null;
  return (
    // The room is below the two, so that the time is seen to belong to what follows it.
    <View testID="event" style={{ gap: 0, paddingBottom: sizes.gap }}>
      <Words kind="quiet">{time(facts.at)}</Words>
      <Words copy>{t(`jobs.event.${facts.kind}`, { who: facts.who || flavorNow().cast?.bear?.name || '', what: facts.what })}</Words>
    </View>
  );
});
