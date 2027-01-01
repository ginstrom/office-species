import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import { Placeholder } from './src/screens/Placeholder';

const Stack = createNativeStackNavigator<{ Placeholder: undefined }>();

export default function App() {
  const { t } = useTranslation();
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Placeholder" component={Placeholder} options={{ title: t('phone.pair.title') }} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
