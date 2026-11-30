// Which Claude model a coding run uses (OP #536). Sonnet by default everywhere: Opus spends a subscription's limits
// several times faster, so it runs only when someone picked it, on the project (setting run_on_opus) or on the machine.
// The machine's choice wins when it has one ("follow the project" is null); nothing else picks Opus.

export const RUN_MODELS = {
  sonnet: { id: 'claude-sonnet-5-5', label: 'Sonnet' },
  opus: { id: 'claude-opus-5-5', label: 'Opus' },
} as const;
export type RunModel = keyof typeof RUN_MODELS;
export const DEFAULT_RUN_MODEL: RunModel = 'sonnet';

export const isRunModel = (v: unknown): v is RunModel => v === 'sonnet' || v === 'opus';

// machine: the machine's own choice (null = follow the project); projectOpus: the project's run_on_opus setting.
export function chooseRunModel(p: { machine?: RunModel | null; projectOpus?: boolean | null }): RunModel {
  if (isRunModel(p.machine)) return p.machine;
  return p.projectOpus === true ? 'opus' : DEFAULT_RUN_MODEL;
}

export const runModelId = (m: RunModel): string => RUN_MODELS[m].id;

// "Sonnet", "Opus", "Haiku" from whatever the run reported (claude-sonnet-5-5, claude-opus-4-1-20250805, sonnet, ...);
// unknown ids are shown as they are, nothing reported is null.
export function modelLabel(model: string | null | undefined): string | null {
  const m = (model ?? '').trim();
  if (!m) return null;
  const family = /\b(opus|sonnet|haiku|fable)\b/i.exec(m.replace(/[-_.]/g, ' '))?.[1]?.toLowerCase();
  if (!family) return m.slice(0, 60);
  const version = /(?:opus|sonnet|haiku|fable)[-_ ]?(\d{1,2})(?!\d)(?:[-_.](\d{1,2})(?!\d))?/i.exec(m)?.slice(1).filter(Boolean).join('.');
  return `${family[0]!.toUpperCase()}${family.slice(1)}${version ? ` ${version}` : ''}`;
}
