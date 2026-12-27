import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '../PixelButton';
import { spanWords } from '@/i18n/time';
import type { CatalogAnswer } from '@shared/levels';
import { costLine, finishedGroups, ranOn, resultKey, totalTokens } from '@shared/tempScreens';
import type { WorkerHistoryEntry } from '@shared/workerHistory';
import { costWords, fmtTokens, modelLabel, relAge } from './words';

/**
 * Past temps, newest first, with the attempts at one job together. Loaded when
 * the tab opens and when main says a row was written, never on a timer.
 */

const PAGE = 50;

const card: CSSProperties = {
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
  padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6
};
const meta: CSSProperties = {
  display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontFamily: 'var(--cth-font-mono)',
  fontSize: 11, color: 'var(--cth-ink-700)'
};
const title: CSSProperties = { fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)' };
const words: CSSProperties = { fontFamily: 'var(--cth-font-ui)', fontSize: 11, lineHeight: '16px', color: 'var(--cth-ink-700)', overflowWrap: 'anywhere' };

function Attempt({ row, catalogs, many }: { row: WorkerHistoryEntry; catalogs: CatalogAnswer[]; many: boolean }) {
  const { t, i18n } = useTranslation();
  const ran = ranOn(row);
  const key = resultKey(row);
  const tokens = totalTokens(row);
  const asked = (value: string): string => ` (${t('levels.finished.asked', { value })})`;
  return (
    <div data-finished-row={row.workerId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <span style={title}>
          {many && row.attempt !== undefined && <>{t('levels.finished.attempt', { n: row.attempt })} · </>}
          <bdi>{row.name}</bdi>
        </span>
        <span style={{ ...words, color: key === 'done' ? 'var(--cth-ink-700)' : 'var(--cth-status-blocked)' }}>
          {t(`levels.finished.result.${key}`)}
        </span>
      </div>
      {!many && <div dir="auto" style={words}>{row.job}</div>}
      <div style={meta}>
        <time dateTime={new Date(row.endedAt).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(row.endedAt)}</time>
        <span>{t('levels.finished.took', { time: spanWords(relAge(Math.max(0, row.endedAt - row.spawnedAt)), t) })}</span>
        {row.level && <span>{t(`levels.name.${row.level}`)}</span>}
        {ran.model && (
          <span>{modelLabel(catalogs, ran.model)}{ran.askedModel ? asked(modelLabel(catalogs, ran.askedModel)) : ''}</span>
        )}
        {ran.effort && (
          <span>{t('levels.temp.effort', { effort: ran.effort })}{ran.askedEffort ? asked(ran.askedEffort) : ''}</span>
        )}
        <span>{t('workersTab.tokens', { value: fmtTokens(tokens) })}</span>
        <span data-cost>{costWords(costLine([row]), t, i18n.language)}</span>
      </div>
      {row.why && <div dir="auto" style={words}>{t('levels.temp.why', { why: row.why })}</div>}
    </div>
  );
}

export function FinishedTemps({ catalogs, heading }: { catalogs: CatalogAnswer[]; heading: CSSProperties }) {
  const { t, i18n } = useTranslation();
  const [rows, setRows] = useState<WorkerHistoryEntry[] | null>(null);
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    const load = (): void => { window.cth.workersHistory().then(setRows).catch(() => { /* main not ready */ }); };
    load();
    return window.cth.onWorkersHistoryUpdated(load);
  }, []);

  if (!rows) return null;
  const { groups, more } = finishedGroups(rows, limit);
  return (
    <div data-finished>
      <span style={heading}>{t('levels.finished.title')}</span>
      <p style={{ ...words, margin: '2px 0 8px' }}>
        {rows.length ? `${t('levels.finished.intro')} ${t('levels.finished.estimated')}` : t('levels.finished.empty')}
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {groups.map((group) => (
          <div key={group[0].id} style={card}>
            {group.length > 1 && (
              <>
                <div style={{ ...title, display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <span>{t('levels.finished.attempts', { count: group.length })}</span>
                  <span data-total>{t('levels.finished.total', { cost: costWords(costLine(group), t, i18n.language) })}</span>
                </div>
                <div dir="auto" style={words}>{group[0].job}</div>
              </>
            )}
            {group.map((row) => (
              <div key={row.id} style={group.length > 1 ? { borderTop: '1px solid var(--cth-ink-300)', paddingTop: 6 } : undefined}>
                <Attempt row={row} catalogs={catalogs} many={group.length > 1} />
              </div>
            ))}
          </div>
        ))}
      </div>
      {more && (
        <div style={{ marginTop: 8 }}>
          <PixelButton variant="secondary" size="sm" onClick={() => setLimit((n) => n + PAGE)}>{t('levels.finished.more')}</PixelButton>
        </div>
      )}
    </div>
  );
}
