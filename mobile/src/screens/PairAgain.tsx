/** The ways from the office's settings to a new code and to the demo. The demo office has neither. */
import { createContext, useContext } from 'react';
import { useWords } from '../parts/words';
import { Button } from './Sheet';

export const ScanContext = createContext<(() => void) | null>(null);

export function PairAgain() {
  const t = useWords();
  const scan = useContext(ScanContext);
  return scan && <Button text={t('phone.app.pairing.another')} press={scan} />;
}

export const DemoContext = createContext<(() => void) | null>(null);

export function OpenDemo() {
  const t = useWords();
  const open = useContext(DemoContext);
  return open && <Button text={t('phone.app.demo.open')} press={open} />;
}
