/** A question and a held request: what each is about. Both are answered on the computer. */
import type { RouteProp } from '@react-navigation/native';
import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { reasonFor } from '../../../src/shared/phoneClient/approval';
import { questionOf } from '../../../src/shared/phoneClient/model';
import { engineName } from '../../../src/shared/phoneClient/text';
import { useOffice } from '../office';
import { Notice, Page, Row, Who, type Line } from '../parts/Page';
import { Said, useTime, useWords, Words } from '../parts/words';
import { Gone } from './Gone';
import type { Pages } from './routes';

const ITEMS = [{ key: 'question' }];

export function QuestionPage({ route: { params: { id } } }: { route: RouteProp<Pages, 'Question'> }) {
  const shown = useOffice((v) => !!v.snapshot);
  return <Page items={shown ? ITEMS : []} render={useCallback(() => <Question id={id} />, [id])} />;
}

export function ApprovalPage({ route: { params: { id } } }: { route: RouteProp<Pages, 'Approval'> }) {
  const shown = useOffice((v) => !!v.snapshot);
  const asker = useRef<string | null>(null);
  return <Page items={shown ? ITEMS : []} render={useCallback(() => <Approval id={id} asker={asker} />, [id])} />;
}

const OnComputer = () => <Notice><Words kind="strong">{useWords()('phone.app.answer')}</Words></Notice>;

const Question = memo(function Question({ id }: { id: string }) {
  const t = useWords();
  const time = useTime();
  const facts = useOffice(({ snapshot }) => {
    const need = snapshot?.needs.find((n) => n.id === id);
    const question = snapshot && need && questionOf(snapshot.questions, need);
    const agent = question && snapshot.agents.find((a) => a.id === question.agent);
    return question ? { question, agent: agent?.name, character: agent?.character } : null;
  });
  if (!facts) return <Gone question />;
  const { question: { card, q, options, multi, recommended, earlier }, agent, character } = facts;
  return (
    <>
      {!!card.trim() && <Words kind="title" copy>{card}</Words>}
      {!!agent && <Who character={character}>{agent}</Who>}
      {!!q.trim() && <Said kind="strong" copy>{q}</Said>}
      {options && multi && <Words kind="quiet">{t('askMe.pickAny')}</Words>}
      {options?.map(({ label, detail }, i) => (
        <Row key={`${i} ${label}`} lines={[
          { text: label, kind: 'strong', said: true }, ...(recommended === i ? [{ text: t('askMe.recommended'), kind: 'tag' } as const] : []), ...(detail ? [{ text: detail, said: true }] : [])
        ]} />
      ))}
      <OnComputer />
      {earlier.length > 0 && <Words kind="heading">{t('phone.earlier')}</Words>}
      {earlier.map((past, i) => (
        <Row key={i} lines={[{ text: past.q, said: true }, { text: past.a, kind: 'strong' }, ...(past.answeredAt ? [{ text: time(past.answeredAt), kind: 'quiet' } as const] : [])]} />
      ))}
    </>
  );
});

/** No longer listed: why it has to be answered at the computer, if its agent's terminal is what waits now. */
const Over = memo(function Over({ agent }: { agent: string | null }) {
  const t = useWords();
  const why = useOffice((v) => (agent !== null && v.snapshot ? reasonFor(v.snapshot.needs, agent, undefined) : undefined));
  return why ? <Notice><Words>{t(why === 'at-desk' ? 'phone.approval.back' : `phone.approval.why.${why}`)}</Words></Notice> : <Gone />;
});

/** Whether this time of the phone's clock has passed, also while the page is open. */
function usePassed(at: number): boolean {
  const [, drawAgain] = useState(0);
  const left = at - Date.now();
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => drawAgain((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [at, left <= 0]);
  return left <= 0;
}

/** Who asks and when. What it would do is sent only to a phone that may answer. `asker` keeps who asked for when it's over. */
const Approval = memo(function Approval({ id, asker }: { id: string; asker: RefObject<string | null> }) {
  const t = useWords();
  const time = useTime();
  const facts = useOffice(({ snapshot, offset }) => {
    const approval = snapshot?.approvals.find((a) => a.id === id);
    if (!snapshot || !approval) return null;
    const { agent, helper, engine, tool, at, until, same } = approval;
    const who = snapshot.agents.find((a) => a.id === agent);
    return { agent, name: who?.name ?? agent, character: who?.character, helper: !!helper, engine, tool, at, until: until - offset, same };
  });
  useEffect(() => { if (facts) asker.current = facts.agent; }, [facts, asker]);
  const late = usePassed(facts?.until ?? 0);
  if (!facts) return <Over agent={asker.current} />;
  const { name, character, helper, engine, tool, at, same = 1 } = facts;
  const lines: Line[] = [
    { text: helper ? t('phone.approval.helperOf', { agent: name }) : name, kind: 'who', character }, { text: engineName(engine) },
    ...(tool ? [{ text: tool, kind: 'path' } as const] : []), { text: t('phone.app.asked', { time: time(at) }), kind: 'quiet' }
  ];
  return (
    <>
      <Words kind="title">{t('phone.held.tag.approval')}</Words>
      <Row lines={lines} />
      {same > 1 && <Words>{t('phone.app.same', { count: same })}</Words>}
      {late ? <Notice><Words kind="strong">{t('phone.approval.why.timed-out')}</Words></Notice> : <OnComputer />}
    </>
  );
});
