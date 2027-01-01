/** The office's pages, for inside a NavigationContainer. Give it the connection or the demo office. */
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useEffect, useMemo } from 'react';
import { setBear, speak } from '../i18n';
import { heldStill, OfficeContext, useOffice, type OfficeSource } from '../office';
import { plainly } from '../parts/marks';
import { useColors } from '../parts/theme';
import { useWords } from '../parts/words';
import { AgentPage } from './Agent';
import { Home } from './Home';
import { JobPage } from './Job';
import { ApprovalPage, QuestionPage } from './Question';
import type { Pages } from './routes';

const Stack = createNativeStackNavigator<Pages>();

export function OfficePages({ source }: { source: OfficeSource }) {
  const still = useMemo(() => heldStill(source), [source]);
  return <OfficeContext.Provider value={still}><Navigator /></OfficeContext.Provider>;
}

function Navigator() {
  const t = useWords();
  const c = useColors();
  const { name, lang, bear } = useOffice((v) => ({ name: v.snapshot?.office.name, lang: v.lang, bear: v.snapshot?.agents.find((a) => a.bear)?.name }));
  // `speak` forgets the bear's name, so that is said after it, for the texts outside these pages.
  useEffect(() => { void (lang ? speak(lang) : Promise.resolve()).then(() => setBear(bear)); }, [lang, bear]);
  return (
    <Stack.Navigator screenOptions={{ headerStyle: { backgroundColor: c.paper }, headerTintColor: c.ink, contentStyle: { backgroundColor: c.paper } }}>
      <Stack.Screen name="Home" component={Home} options={{ title: plainly(name ?? 'Office Species') }} />
      <Stack.Screen name="Job" component={JobPage} options={{ title: t('phone.app.job') }} />
      <Stack.Screen name="Agent" component={AgentPage} options={{ title: t('phone.app.agent') }} />
      <Stack.Screen name="Question" component={QuestionPage} options={{ title: t('phone.need.question') }} />
      <Stack.Screen name="Approval" component={ApprovalPage} options={{ title: t('phone.approval.title') }} />
    </Stack.Navigator>
  );
}
