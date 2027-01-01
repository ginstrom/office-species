/**
 * DEVELOPMENT BUILDS ONLY: a code's text instead of the camera, which a simulator doesn't have. Metro puts `none.ts`
 * in its place unless APP_VARIANT is "development". English only: nobody but us sees it.
 */
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { sizes, useColors } from '../parts/theme';
import { Button } from '../screens/Sheet';

export function CodeEntry({ read }: { read: (text: string) => void }) {
  const c = useColors();
  const [text, setText] = useState('');
  return (
    <View style={{ gap: sizes.gap }}>
      <TextInput testID="code-text" accessibilityLabel="DEV-CODE-ENTRY" placeholder="Development: the code's text" placeholderTextColor={c.quiet}
        value={text} onChangeText={setText} autoCapitalize="none" autoCorrect={false}
        style={{ minHeight: sizes.touch, borderWidth: 1, borderColor: c.line, color: c.ink, padding: sizes.gap }} />
      <Button text="Use this text" press={() => read(text.trim())} />
    </View>
  );
}
