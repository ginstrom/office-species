/** The page's thing is over or was never here. A job or a question may also be one of those the office was too large to send. */
import { memo } from 'react';
import { useOffice } from '../office';
import { useWords, Words } from '../parts/words';

export const Gone = memo(function Gone({ job = false, question = false }: { job?: boolean; question?: boolean }) {
  const t = useWords();
  const left = useOffice((v) => ({ jobs: !!v.snapshot?.office.left, questions: !!v.snapshot?.office.leftQuestions }));
  return <Words>{t(job && left.jobs ? 'phone.left.job' : question && left.questions ? 'phone.app.left.question' : 'phone.gone')}</Words>;
});
