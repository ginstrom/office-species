/** The way from the office's settings to a new code. The demo office has none. */
import { createContext, useContext } from 'react';
import { useWords } from '../parts/words';
import { Button } from './Sheet';

export const ScanContext = createContext<(() => void) | null>(null);

export function PairAgain() {
  const t = useWords();
  const scan = useContext(ScanContext);
  return scan && <Button text={t('phone.app.pairing.another')} press={scan} />;
}
