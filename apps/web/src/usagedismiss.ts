// Dismissing the usage banner hides it until the situation gets worse (80% -> limit reached, or the other limit),
// or the month turns over. The choice is per browser.
import type { UsageLimits } from './api';

export const DISMISS_KEY = 'openpocket_usage_banner_dismissed';

// What the banner is showing now, or null when it shows nothing.
export function bannerLevel(lim: Pick<UsageLimits, 'pause' | 'money'> | null): string | null {
  if (!lim) return null;
  if (lim.pause) return `pause:${lim.pause.kind}`;
  return lim.money.level === 'warn80' ? 'warn80' : null;
}

export const dismissToken = (level: string, month: string): string => `${month}:${level}`;

export function isDismissed(stored: string | null, level: string | null, month: string): boolean {
  return level !== null && stored === dismissToken(level, month);
}
