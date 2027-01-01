/** One agent: what it runs on, what it's doing, and what it waits for. */
import { useNavigation, type RouteProp } from '@react-navigation/native';
import { memo, useCallback } from 'react';
import { engineName } from '../../../src/shared/phoneClient/text';
import { useOffice } from '../office';
import { Notice, Page, Row, Who } from '../parts/Page';
import { Tag, useWords, Words } from '../parts/words';
import { Gone } from './Gone';
import { openPage, type Navigation, type Pages } from './routes';

const ITEMS = [{ key: 'agent' }];

export function AgentPage({ route: { params: { id } } }: { route: RouteProp<Pages, 'Agent'> }) {
  const shown = useOffice((v) => !!v.snapshot);
  return <Page items={shown ? ITEMS : []} render={useCallback(() => <Agent id={id} />, [id])} />;
}

const Agent = memo(function Agent({ id }: { id: string }) {
  const t = useWords();
  const navigation = useNavigation<Navigation>();
  const facts = useOffice(({ snapshot }) => {
    const agent = snapshot?.agents.find((a) => a.id === id);
    return snapshot && agent ? { agent, control: snapshot.controls.find((c) => c.agent === id), waiting: snapshot.needs.filter((n) => n.agent === id) } : null;
  });
  if (!facts) return <Gone />;
  const { agent, control, waiting } = facts;
  const about = [['engine', engineName(agent.engine)], ['state', t(`phone.agent.states.${agent.state}`)], ...(agent.work ? [['work', agent.work]] : [])];
  return (
    <>
      <Who kind="title" character={agent.character} copy>{agent.name}</Who>
      <Words>{agent.title}</Words>
      {about.map(([name, text]) => <Row key={name} lines={[{ text: t(`phone.agent.${name}`), kind: 'quiet' }, { text, said: name === 'work' }]} />)}
      {control?.paused && <Words>{t('phone.agent.paused')}</Words>}
      {control?.stopping && <Words>{t('phone.agent.stopping')}</Words>}
      {!!control?.steers && <Words>{t('phone.agent.steers', { count: control.steers })}</Words>}
      {waiting.map(({ id: need, kind, reply, job, approval, why }) => (
        <Notice key={need}>
          <Tag>{t(`phone.need.${reply ? 'reply' : kind}`)}</Tag>
          {reply && job ? <Row lines={[{ text: t('phone.held.see') }]} open={() => openPage(navigation, 'Job', job)} />
            : approval ? <Row lines={[{ text: t('phone.approval.open') }]} open={() => openPage(navigation, 'Approval', approval)} />
              : why ? <Words>{t(`phone.approval.why.${why}`)}</Words>
                : kind !== 'question' && <Words>{t('phone.app.answer')}</Words>}
        </Notice>
      ))}
    </>
  );
});
