import type { ManagedTab } from '@/utils/tabItems';

export type TabPreviewKind =
  | 'web'
  | 'web-store'
  | 'newtab'
  | 'settings'
  | 'extensions'
  | 'history'
  | 'bookmarks'
  | 'downloads'
  | 'flags'
  | 'chrome'
  | 'file'
  | 'localhost';

export interface TabPreviewMeta {
  kind: TabPreviewKind;
  label: string;
}

export const optionId = (tabId: number): string => {
  return `recent-tab-${tabId}`;
};

export const tabInitials = (tab: ManagedTab): string => {
  const title = tab.customName || tab.title || tab.url || 'Tab';

  return title.trim().slice(0, 1).toLocaleUpperCase();
};

export const tabHost = (tab: ManagedTab): string => {
  try {
    return new URL(tab.url || '').hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const isLoopbackHost = (hostname: string): boolean => {
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '0.0.0.0' || hostname === '[::1]') {
    return true;
  }

  const ipv4Parts = hostname.split('.');

  if (ipv4Parts.length !== 4 || ipv4Parts[0] !== '127') {
    return false;
  }

  return ipv4Parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

const fileBaseName = (pathname: string): string => {
  const segment = pathname.split('/').filter(Boolean).pop();

  if (!segment) {
    return 'Local file';
  }

  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export const tabPreviewMeta = (tab: ManagedTab): TabPreviewMeta => {
  const rawUrl = tab.url?.trim() ?? '';

  if (!rawUrl) {
    return { kind: 'newtab', label: 'New Tab' };
  }

  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    return { kind: 'web', label: '' };
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname === 'chromewebstore.google.com' ||
    (hostname === 'chrome.google.com' && (parsed.pathname === '/webstore' || parsed.pathname.startsWith('/webstore/')))
  ) {
    return { kind: 'web-store', label: 'Chrome Web Store' };
  }

  if (protocol === 'file:') {
    return { kind: 'file', label: fileBaseName(parsed.pathname) };
  }

  if (protocol === 'chrome:' || protocol === 'edge:' || protocol === 'brave:' || protocol === 'arc:') {
    switch (hostname) {
      case 'newtab':
      case 'new-tab-page':
        return { kind: 'newtab', label: 'New Tab' };
      case 'settings':
      case 'password-manager':
        return { kind: 'settings', label: 'Settings' };
      case 'extensions':
        return { kind: 'extensions', label: 'Extensions' };
      case 'history':
        return { kind: 'history', label: 'History' };
      case 'bookmarks':
        return { kind: 'bookmarks', label: 'Bookmarks' };
      case 'downloads':
        return { kind: 'downloads', label: 'Downloads' };
      case 'flags':
        return { kind: 'flags', label: 'Experiments' };
      default:
        return { kind: 'chrome', label: hostname ? `${protocol}//${hostname}` : 'Browser page' };
    }
  }

  if (protocol === 'chrome-extension:' || protocol === 'extension:') {
    return { kind: 'extensions', label: 'Extension' };
  }

  if (protocol === 'about:') {
    return { kind: 'newtab', label: rawUrl };
  }

  if ((protocol === 'http:' || protocol === 'https:') && isLoopbackHost(hostname)) {
    return { kind: 'localhost', label: parsed.port ? `${hostname}:${parsed.port}` : hostname };
  }

  return { kind: 'web', label: hostname.replace(/^www\./, '') };
};
