// One behaviour for every action button (OP #767): while the request runs the button is busy (spinner, disabled) and a second click is ignored;
// when it returns the button is free again, and a failure becomes a plain message. Pure, so it is tested without a browser.
export interface ActionHooks { busy: (b: boolean) => void; error: (message: string | null) => void }

export function plainError(e: unknown): string {
  const m = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return m.trim() || 'Something went wrong. Try again.';
}

/** Wraps a click handler. A handler that returns a promise is tracked; any other return value is left alone. */
export function guardAction(fn: (() => unknown) | undefined, hooks: ActionHooks): () => void {
  let inFlight = false;
  return () => {
    if (!fn || inFlight) return;
    hooks.error(null);
    let r: unknown;
    try { r = fn(); } catch (e) { hooks.error(plainError(e)); return; }
    if (!r || typeof (r as Promise<unknown>).then !== 'function') return;
    inFlight = true;
    hooks.busy(true);
    (r as Promise<unknown>).then(() => undefined, (e) => hooks.error(plainError(e))).then(() => { inFlight = false; hooks.busy(false); });
  };
}
