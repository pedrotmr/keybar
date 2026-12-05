import type { TabSwitcherSnapshot } from '@/utils/paletteTabsSnapshot';
import type { TabSwitcherReleaseKey } from '@/utils/tabSwitcherKeyRelease';

export interface TabSwitcherProps {
  onClose: () => void;
  initialSnapshot?: TabSwitcherSnapshot | null;
  autoSwitchOnRelease?: boolean;
  openedAt?: number;
  modifierReleasedAtOpen?: boolean;
  releaseKey?: TabSwitcherReleaseKey | null;
  surface?: 'popup' | 'overlay';
  cycleVersion?: number;
}
