import { ResultGlyph } from '@/components/results/ResultGlyph';
import { WebStoreGlyph } from '@/components/results/ResultGlyph/WebStoreGlyph';
import type { ManagedTab } from '@/utils/tabItems';
import { tabHost, tabInitials, tabPreviewMeta, type TabPreviewKind } from '../helpers';
import { TabFavicon } from './TabFavicon';

interface TabPreviewFallbackProps {
  tab: ManagedTab;
}

function PreviewKindGlyph({ kind }: { kind: Exclude<TabPreviewKind, 'web'> }) {
  switch (kind) {
    case 'web-store':
      return <WebStoreGlyph />;
    case 'newtab':
      return <ResultGlyph kind="plus" />;
    case 'settings':
      return <ResultGlyph kind="settings" />;
    case 'extensions':
      return <ResultGlyph kind="extension" />;
    case 'history':
      return <ResultGlyph kind="history" />;
    case 'bookmarks':
      return <ResultGlyph kind="bookmark" />;
    case 'downloads':
      return <ResultGlyph kind="download" />;
    case 'flags':
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M7.5 3.5h5M8.5 3.5v4.3l-3.7 6.5A1.6 1.6 0 0 0 6.2 16.5h7.6a1.6 1.6 0 0 0 1.4-2.2l-3.7-6.5V3.5" />
          <path d="M6.8 12.2h6.4" />
        </svg>
      );
    case 'file':
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M5.5 3.2h6l3.5 3.5v10.1a1.2 1.2 0 0 1-1.2 1.2H5.5a1.2 1.2 0 0 1-1.2-1.2V4.4a1.2 1.2 0 0 1 1.2-1.2Z" />
          <path d="M11.3 3.4v3.5h3.5M7.3 10.5h5.4M7.3 13.5h3.6" />
        </svg>
      );
    case 'localhost':
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.8" y="3.8" width="14.4" height="12.4" rx="2.1" />
          <path d="m6.5 8.2 2.4 2-2.4 2M10.4 12.2h3.1" />
        </svg>
      );
    case 'chrome':
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="6.8" />
          <circle cx="10" cy="10" r="2.5" />
          <path d="M10 7.5h6.3M7.8 11.2 4.7 5.8M12.2 11.2l-3.1 5.4" />
        </svg>
      );
  }
}

export function TabPreviewFallback({ tab }: TabPreviewFallbackProps) {
  const preview = tabPreviewMeta(tab);
  const host = tabHost(tab);

  if (preview.kind !== 'web') {
    return (
      <div className={`tab-preview-fallback is-kind-${preview.kind}`} aria-hidden="true">
        <span className="tab-preview-emblem is-glyph">
          <PreviewKindGlyph kind={preview.kind} />
        </span>
        <span className="tab-preview-host">{preview.label}</span>
      </div>
    );
  }

  return (
    <div className="tab-preview-fallback" aria-hidden="true">
      <span className="tab-preview-emblem">
        <span>{tabInitials(tab)}</span>
        {tab.favIconUrl && <TabFavicon key={tab.favIconUrl} src={tab.favIconUrl} />}
      </span>
      <span className="tab-preview-host">{host || 'Open tab'}</span>
    </div>
  );
}
