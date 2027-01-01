/** The one page you see first: who's waiting, what's being done, and what came of it. */
import { useNavigation } from '@react-navigation/native';
import { memo, useCallback, useState } from 'react';
import type { PhoneSnapshot } from '../../../src/shared/phone/protocol';
import { atWork, homeLists, nameOf, questionOf } from '../../../src/shared/phoneClient/model';
import type { Need } from '../../../src/shared/attention';
import { flavorNow } from '../i18n';
import { useOffice } from '../office';
import { stateOf } from '../parts/held';
import { Page, Row, Who, type Line } from '../parts/Page';
import { useTime, useWords, Words } from '../parts/words';
import { openPage, type Navigation, type Target } from './routes';

type HomeItem = { key: string } & (
  | { is: 'clear' | 'left' | 'left-questions' } | { is: 'heading'; words: string; count?: number }
  | { is: 'need' | 'job'; id: string } | { is: 'more'; count: number; all: boolean }
);

function itemsOf(snapshot: PhoneSnapshot, all: boolean): HomeItem[] {
  const { waiting, cutOff, active, recent, earlier } = homeLists(snapshot);
  const jobs = (list: { id: string }[]): HomeItem[] => list.map(({ id }) => ({ key: `job ${id}`, is: 'job', id }));
  return [
    ...(waiting.length + cutOff.length === 0 ? [{ key: 'clear', is: 'clear' } as const] : [
      { key: 'waiting', is: 'heading', ...(waiting.length ? { words: 'native.tray.needYou', count: snapshot.people } : { words: 'jobs.stopped.badge' }) } as const,
      ...waiting.map(({ id }) => ({ key: `need ${id}`, is: 'need', id }) as const),
      ...jobs(cutOff)
    ]),
    ...(snapshot.office.leftQuestions ? [{ key: 'left questions', is: 'left-questions' } as const] : []),
    { key: 'active', is: 'heading', words: 'native.tray.jobs', count: active.length },
    ...jobs(active),
    ...(recent.length + earlier.length ? [{ key: 'closed', is: 'heading', words: 'jobs.closed' } as const] : []),
    ...jobs(all ? [...recent, ...earlier] : recent),
    ...(earlier.length ? [{ key: 'more', is: 'more', count: earlier.length, all } as const] : []),
    ...(snapshot.office.left ? [{ key: 'left', is: 'left' } as const] : [])
  ];
}

export function Home() {
  const [all, setAll] = useState(false);
  const items = useOffice(useCallback((v) => (v.snapshot ? itemsOf(v.snapshot, all) : []), [all]));
  const toggle = useCallback(() => setAll((was) => !was), []);
  const render = useCallback((item: HomeItem) => (
    item.is === 'need' ? <NeedRow id={item.id} /> : item.is === 'job' ? <JobRow id={item.id} /> : <Other item={item} toggle={toggle} />
  ), [toggle]);
  return <Page items={items} render={render} />;
}

const Other = memo(function Other({ item, toggle }: { item: HomeItem; toggle: () => void }) {
  const t = useWords();
  const { left, leftQuestions, bear } = useOffice((v) => ({ left: v.snapshot?.office.left, leftQuestions: v.snapshot?.office.leftQuestions, bear: v.snapshot?.agents.find((a) => a.bear)?.character }));
  if (item.is === 'heading') return <Words kind="heading">{t(item.words, { count: item.count })}</Words>;
  if (item.is === 'clear') return <Who character={bear}>{flavorNow().signs?.phoneClear ?? ''}</Who>;
  if (item.is === 'left') return <Words kind="quiet">{t('phone.left.count', { count: left })}</Words>;
  if (item.is === 'left-questions') return <Words>{t('phone.app.left.questions', { count: leftQuestions })}</Words>;
  if (item.is !== 'more') return null;
  return <Row lines={[{ text: item.all ? t('jobs.showLess') : t('jobs.showAll', { count: item.count }) }]} open={toggle} />;
});

/** Where a need leads, as on the web page. */
function targetOf(need: Need, asks: boolean, agent?: string): Target | undefined {
  if (need.reply && need.job) return { page: 'Job', id: need.job };
  if (asks) return { page: 'Question', id: need.id };
  if (need.approval) return { page: 'Approval', id: need.approval };
  if (agent) return { page: 'Agent', id: agent };
  return need.job ? { page: 'Job', id: need.job } : undefined;
}

const NeedRow = memo(function NeedRow({ id }: { id: string }) {
  const t = useWords();
  const navigation = useNavigation<Navigation>();
  const facts = useOffice((v) => {
    const { needs, agents, questions, approvals, jobs } = v.snapshot ?? { needs: [], agents: [], questions: [], approvals: [], jobs: [] };
    const need = needs.find((n) => n.id === id);
    if (!need) return null;
    const agent = agents.find((a) => a.id === need.agent);
    const question = questionOf(questions, need);
    const asks = need.reply ? jobs.find((j) => j.id === need.job)?.asks?.text : undefined;
    return {
      kind: need.reply ? 'reply' : need.kind, why: need.why, agent: agent?.name, character: agent?.character,
      // The question is at the end of what was said.
      about: [asks?.split('\n').filter((l) => l.trim()).at(-1), question && (question.q || question.card)],
      tool: approvals.find((a) => a.id === need.approval)?.tool,
      target: targetOf(need, !!question, agent?.id)
    };
  });
  if (!facts) return null;
  const { target } = facts;
  const lines: Line[] = [
    { text: t(`phone.need.${facts.kind}`), kind: 'tag' },
    ...(facts.agent ? [{ text: facts.agent, kind: 'who', character: facts.character } as const] : []),
    ...facts.about.flatMap((text) => (text ? [{ text, said: true }] : [])),
    ...(facts.tool ? [{ text: facts.tool }] : []),
    ...(facts.why ? [{ text: t(`phone.approval.why.${facts.why}`) }] : [])
  ];
  return <Row lines={lines} open={target && (() => openPage(navigation, target.page, target.id))} />;
});

const JobRow = memo(function JobRow({ id }: { id: string }) {
  const t = useWords();
  const time = useTime();
  const navigation = useNavigation<Navigation>();
  const facts = useOffice(({ snapshot }) => {
    const job = snapshot?.jobs.find((j) => j.id === id);
    if (!snapshot || !job) return null;
    return {
      title: job.title || job.id, result: job.state !== 'open' ? job.result : undefined, closedAt: job.closedAt, ...stateOf(job, snapshot),
      who: (job.state === 'open' && !job.stopped ? atWork(job) : []).map((one) => ({ text: nameOf(snapshot.agents, one, job), character: snapshot.agents.find((a) => a.id === one)?.character }))
    };
  });
  if (!facts) return null;
  const lines: Line[] = [
    { text: facts.title, kind: 'strong' },
    ...(facts.result ? [{ text: facts.result, said: true }] : []),
    { text: t(facts.tag), kind: 'tag' },
    ...(facts.closedAt ? [{ text: time(facts.closedAt), kind: 'quiet' } as const] : []),
    ...(facts.waits ? [{ text: t(facts.waits.key, facts.waits.more) }] : []),
    ...facts.who.map((who) => ({ ...who, kind: 'who' }) as const)
  ];
  return <Row lines={lines} open={() => openPage(navigation, 'Job', id)} />;
});
