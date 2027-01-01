/** The page's thing is over or was never here. A job may also be one of those the office was too large to send. */
import { memo } from 'react';
import { useOffice } from '../office';
import { useWords, Words } from '../parts/words';

export const Gone = memo(function Gone({ job = false }: { job?: boolean }) {
  const t = useWords();
  const left = useOffice((v) => !!v.snapshot?.office.left);
  return <Words>{t(job && left ? 'phone.left.job' : 'phone.gone')}</Words>;
});
