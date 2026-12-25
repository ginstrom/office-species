/** What an installed engine can do here, and what would turn on the rest (#8). */
import { useTranslation } from 'react-i18next';
import { ENGINE_FEATURES, type EngineFeatureReport, type FeatureState } from '../../../shared/engineFeatures';

const MARK: Record<FeatureState, string> = { available: '✓', 'needs-setup': '!', unavailable: '×', unknown: '?' };
const FILL: Record<FeatureState, string> = {
  available: 'var(--cth-mint-light)', 'needs-setup': 'var(--cth-lemon-light)', unavailable: 'var(--cth-cream-200)', unknown: 'var(--cth-cream-100)'
};

export function EngineFeatures({ report }: { report: EngineFeatureReport | undefined }) {
  const { t } = useTranslation();
  if (!report?.installed) return null;
  return (
    <ul data-engine-features={report.engine} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, lineHeight: 1.5 }}>
      {ENGINE_FEATURES.map((feature) => {
        const { state, reason } = report.features[feature];
        return (
          <li key={feature} data-feature-state={state} style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
            <span aria-hidden style={{
              width: 16, flexShrink: 0, textAlign: 'center', background: FILL[state], color: 'var(--cth-ink-900)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
            }}>{MARK[state]}</span>
            <span style={{ minWidth: 0 }}>
              {t(`engineFeatures.feature.${feature}`)}
              <span style={{ color: 'var(--cth-ink-500)' }}>
                {' · '}{t(`engineFeatures.state.${state}`)}{reason ? ` · ${t(`engineFeatures.reason.${reason}`)}` : ''}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
