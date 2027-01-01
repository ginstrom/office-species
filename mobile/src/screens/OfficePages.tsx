/** The office's pages, for inside a NavigationContainer. Give it the connection or the demo office, and how to forget it. */
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useEffect, useMemo } from 'react';
import { setBear, speak } from '../i18n';
import { Platform, useWindowDimensions } from 'react-native';
import { heldStill, OfficeContext, useOffice, type OfficeSource } from '../office';
import { plainly } from '../parts/marks';
import { palettes, titleSize, useColors } from '../parts/theme';
import { useWords } from '../parts/words';
import { AgentPage } from './Agent';
import { Home } from './Home';
import { JobPage } from './Job';
import { ApprovalPage, QuestionPage } from './Question';
import { LicensePage, LicensesPage } from './Licenses';
import type { Pages } from './routes';
import { SettingsButton, SettingsPage, type Forget } from './Settings';

const Stack = createNativeStackNavigator<Pages>();

export function OfficePages({ source, forget }: { source: OfficeSource; forget: Forget }) {
  const still = useMemo(() => heldStill(source), [source]);
  return <OfficeContext.Provider value={still}><Navigator forget={forget} /></OfficeContext.Provider>;
}

function Navigator({ forget }: { forget: Forget }) {
  const t = useWords();
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const { name, lang, bear } = useOffice((v) => ({ name: v.snapshot?.office.name, lang: v.lang, bear: v.snapshot?.agents.find((a) => a.bear)?.name }));
  // `speak` forgets the bear's name, so that is said after it, for the texts outside these pages.
  useEffect(() => {
    let gone = false;
    void (lang ? speak(lang) : Promise.resolve()).then(() => { if (!gone) setBear(bear); });
    return () => { gone = true; };
  }, [lang, bear]);
  // A forgotten office's name doesn't stay.
  useEffect(() => () => setBear(undefined), []);
  return (
    <Stack.Navigator screenOptions={{ statusBarStyle: c === palettes.dark ? 'light' : 'dark', headerStyle: { backgroundColor: c.paper }, headerTintColor: c.ink, headerTitleStyle: { fontSize: titleSize(Platform.OS, fontScale) }, contentStyle: { backgroundColor: c.paper } }}>
      <Stack.Screen name="Home" component={Home} options={{ title: plainly(name ?? 'Office Species'), headerRight: SettingsButton }} />
      <Stack.Screen name="Job" component={JobPage} options={{ title: t('phone.app.job') }} />
      <Stack.Screen name="Agent" component={AgentPage} options={{ title: t('phone.app.agent') }} />
      <Stack.Screen name="Question" component={QuestionPage} options={{ title: t('phone.need.question') }} />
      <Stack.Screen name="Approval" component={ApprovalPage} options={{ title: t('phone.approval.title') }} />
      <Stack.Screen name="Settings" options={{ title: t('phone.settings.title') }}>{() => <SettingsPage forget={forget} />}</Stack.Screen>
      <Stack.Screen name="Licenses" component={LicensesPage} options={{ title: t('phone.app.settings.licenses') }} />
      <Stack.Screen name="License" component={LicensePage} options={{ title: t('phone.app.settings.licenses') }} />
    </Stack.Navigator>
  );
}
