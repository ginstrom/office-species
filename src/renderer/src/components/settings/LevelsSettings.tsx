import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '../PixelButton';
import { settingsKit } from './classicChrome';
import { classifyEngineAvailability } from '@shared/engineAvailability';
import { LEVELS, normalizeLevels, type CatalogAnswer, type Level, type LevelEngine, type LevelsConfig } from '@shared/levels';
import { levelRow, loadChoices, withEffort, withModel, withRow } from '@shared/tempScreens';
import type { ToolStatus } from '@shared/toolCatalog';

/**
 * The model and effort for each level, for each engine that has levels. The
 * choices come from the installed engine. Nothing is written here: the change
 * goes to the form's own Save.
 */

const ENGINES: ReadonlyArray<{ id: LevelEngine; name: string }> = [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }];
/** The value of "same as now", which removes the row. */
const SAME = '\u0000same';

const small: CSSProperties = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' };
const cell: CSSProperties = { padding: '3px 6px 3px 0', verticalAlign: 'top', textAlign: 'start' };
const head: CSSProperties = { ...cell, ...small, fontWeight: 400 };
const select: CSSProperties = { ...settingsKit.input, minWidth: 0 };

export function LevelsSettings({ value, normalModel, onChange }: {
  value: LevelsConfig | undefined;
  /** What a Claude temp with no level gets today. */
  normalModel: string | undefined;
  onChange: (next: LevelsConfig) => void;
}) {
  const { t } = useTranslation();
  const config = normalizeLevels(value);
  const [catalogs, setCatalogs] = useState<CatalogAnswer[] | null>(null);
  const [tools, setTools] = useState<ToolStatus[]>();
  const [checking, setChecking] = useState(false);

  const check = useCallback((fresh: boolean) => {
    setChecking(true);
    void loadChoices(() => window.cth.engineCatalog({ fresh }), () => window.cth.toolsStatus()).then((found) => {
      setCatalogs(found.catalogs);
      setTools(found.tools);
      setChecking(false);
    });
  }, []);
  useEffect(() => check(false), [check]);

  return (
    <div data-levels>
      <div style={settingsKit.sectionHead}>{t('levels.settings.title')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <span style={small}>{t('levels.settings.desc')}</span>

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, color: 'var(--cth-ink-900)' }}>{t('levels.settings.allowed')}</span>
          <select
            data-allowed
            style={{ ...select, width: 'auto' }}
            value={config.allowed}
            onChange={(e) => onChange({ ...config, allowed: e.target.value as Level })}
          >
            {LEVELS.map((l) => <option key={l} value={l}>{t(`levels.name.${l}`)}</option>)}
          </select>
        </label>
        <span style={small}>{t('levels.settings.allowedHint')} {t('levels.settings.hardNote')}</span>

        {ENGINES.map(({ id: engine, name }) => {
          const catalog = catalogs?.find((c) => c.engine === engine) ?? null;
          const found = classifyEngineAvailability(tools, engine).state;
          const missing = found === 'installs-on-first-run' || found === 'not-installable';
          return (
            <div key={engine} data-engine={engine}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)', marginBottom: 2 }}>{name}</div>
              {!catalogs ? <span style={small}>{t('levels.settings.checking')}</span>
                : missing ? <span style={small}>{t('levels.settings.notInstalled', { engine: name })}</span>
                  : (
                    <>
                      {catalog?.source !== 'engine' && <div style={{ ...small, marginBottom: 4 }}>{t('levels.settings.unchecked', { engine: name })}</div>}
                      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                        <thead>
                          <tr>
                            <th style={{ ...head, width: '16%' }}>{t('levels.settings.level')}</th>
                            <th style={{ ...head, width: '36%' }}>{t('levels.settings.model')}</th>
                            <th style={{ ...head, width: '30%' }}>{t('levels.settings.effort')}</th>
                            <th style={head} />
                          </tr>
                        </thead>
                        <tbody>
                          {LEVELS.map((level) => {
                            const row = levelRow(engine, level, config, normalModel, catalog);
                            const where = { engine: name, level: t(`levels.name.${level}`) };
                            const listed = catalog?.models ?? [];
                            const today = level === 'normal' && engine === 'claude';
                            return (
                              <tr key={level} data-level={level}>
                                <th scope="row" style={{ ...cell, fontSize: 13, fontWeight: 400, color: 'var(--cth-ink-900)' }}>{where.level}</th>
                                <td style={cell}>
                                  <select
                                    data-model
                                    aria-label={t('levels.settings.modelFor', where)}
                                    style={select}
                                    value={row.sameAsNow ? SAME : row.model}
                                    onChange={(e) => (e.target.value === SAME
                                      ? onChange(withRow(config, engine, level, null))
                                      : onChange(withModel(config, engine, level, normalModel, e.target.value)))}
                                  >
                                    <option value="">{t('levels.settings.ownModel', { engine: name })}</option>
                                    {today && <option value={SAME}>{t('levels.settings.sameAsNow', { model: listed.find((m) => m.id === normalModel)?.label ?? normalModel ?? t('levels.settings.ownModel', { engine: name }) })}</option>}
                                    {listed.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                                    {row.model && !listed.some((m) => m.id === row.model) && (
                                      <option value={row.model}>{row.unlisted ? t('levels.settings.notListed', { model: row.model }) : row.model}</option>
                                    )}
                                  </select>
                                </td>
                                <td style={cell}>
                                  <select
                                    data-effort
                                    aria-label={t('levels.settings.effortFor', where)}
                                    style={select}
                                    value={row.effort}
                                    onChange={(e) => onChange(withEffort(config, engine, level, normalModel, e.target.value))}
                                  >
                                    <option value="">{t('levels.settings.ownEffort')}</option>
                                    {row.efforts.map((e) => <option key={e} value={e}>{e}</option>)}
                                  </select>
                                  {row.sameAsNow && row.efforts.length > 0 && (
                                    <div data-pins style={small}>{t('levels.settings.pinsModel')}</div>
                                  )}
                                  {row.savedEffort && (
                                    <div style={small}>
                                      {row.effort
                                        ? t('levels.settings.savedEffort', { saved: row.savedEffort, used: row.effort })
                                        : t('levels.settings.savedEffortNone', { saved: row.savedEffort })}
                                    </div>
                                  )}
                                </td>
                                <td style={{ ...cell, paddingRight: 0 }}>
                                  {row.saved && (
                                    <PixelButton
                                      variant="ghost" size="sm" title={t('levels.settings.resetFor', where)}
                                      style={{ whiteSpace: 'normal', height: 'auto', minHeight: 24, padding: '4px 6px', lineHeight: '16px' }}
                                      onClick={() => onChange(withRow(config, engine, level, null))}
                                    >{t('levels.settings.reset')}</PixelButton>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </>
                  )}
            </div>
          );
        })}

        <div>
          <PixelButton variant="secondary" size="sm" disabled={checking} onClick={() => check(true)}>
            {checking ? t('levels.settings.checking') : t('levels.settings.recheck')}
          </PixelButton>
        </div>
      </div>
    </div>
  );
}
