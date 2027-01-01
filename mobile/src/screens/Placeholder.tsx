/** Stands where the pairing and office screens will be. */
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';

export function Placeholder() {
  const { t } = useTranslation();
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
      <Text style={styles.text}>{t('phone.pair.intro')}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20 },
  text: { fontSize: 17, lineHeight: 24 }
});
