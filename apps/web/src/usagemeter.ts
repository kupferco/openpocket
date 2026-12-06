// Pure rules for the top-bar usage rings (OP #717, part 2 of plan #701): percent, level and the words, no React.
export type RingLevel = 'ok' | 'warn' | 'over' | 'none';

export const clampPercent = (p: number | null | undefined): number => (p == null || !Number.isFinite(p) ? 0 : Math.min(100, Math.max(0, Math.round(p))));

// Same thresholds as the usage limits: 80% warns, 100% is over.
export const ringLevel = (p: number | null | undefined): RingLevel => (p == null || !Number.isFinite(p) ? 'none' : p >= 100 ? 'over' : p >= 80 ? 'warn' : 'ok');

// Circle geometry: stroke length filled for a percent (r = 10 in a 24 box).
export const RING_R = 10;
export const RING_C = 2 * Math.PI * RING_R;
export const ringDash = (p: number | null | undefined): number => (clampPercent(p) / 100) * RING_C;

export const ringLabel = (what: string, p: number | null | undefined): string => (p == null ? `${what}: no plan limit known` : `${what}: ${clampPercent(p)} percent of the plan used`);

// "1h 05m" / "42 min" for Actions minutes.
export const minutesText = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`);

export const providerLabel = (key: string): string => ({ claude: 'Claude', anthropic: 'Claude', openai: 'OpenAI / ChatGPT', codex: 'OpenAI / ChatGPT', gemini: 'Gemini', grok: 'Grok', xai: 'Grok', untagged: 'Not tagged' } as Record<string, string>)[key] ?? key;

export const purposeLabel = (key: string): string => key === 'untagged' ? 'Not tagged' : key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
