// Moving a feature between Active, Backlog and Archive (OP #805). Pure: the one rule set for the row menu, the feature page and the API.
// The place is derived (featurelistrules.ts) unless the owner chose one: `releases.board_override` is 'active', 'backlog' or 'archived'.

export type BoardPlace = 'active' | 'backlog' | 'archive';
export const BOARD_PLACES: BoardPlace[] = ['active', 'backlog', 'archive'];
export type BoardOverride = 'active' | 'backlog' | 'archived';

export const PLACE_LABEL: Record<BoardPlace, string> = { active: 'Active', backlog: 'Backlog', archive: 'Archive' };
export const moveLabel = (to: BoardPlace): string => `Move to ${PLACE_LABEL[to]}`;

/** What the move rules read from a feature. `busy` = an agent is coding on one of its tasks right now. */
export interface MoveInput { state: string; /** Where it is now; the server leaves it out and checks only the state rules. */ place?: BoardPlace; going?: boolean; deploying?: boolean; busy?: boolean }

/** Why a feature cannot move to `to`, or null when it can. */
export function whyNotMove(f: MoveInput, to: BoardPlace): string | null {
  if (f.place === to) return `It is already in ${PLACE_LABEL[to]}.`;
  if (f.state === 'closed') return 'A closed feature stays in the Archive.';
  const running = f.state === 'going_out' || !!f.going || !!f.deploying || !!f.busy;
  if (to === 'archive' && running) return 'It is running or going out. Archive it when that is finished.';
  if (to === 'backlog') {
    if (f.state === 'live') return 'A live feature cannot go back to the Backlog.';
    if (running) return 'It is running or going out, so it cannot go to the Backlog.';
  }
  return null;
}

/** The moves to offer, in the order Active, Backlog, Archive: only the ones that make sense where it is now. */
export const movesFor = (f: MoveInput): BoardPlace[] => BOARD_PLACES.filter((to) => whyNotMove(f, to) === null);

/** The stored choice for a place: Active and Backlog are explicit, Archive is `archived`. */
export const overrideFor = (to: BoardPlace): BoardOverride => (to === 'archive' ? 'archived' : to);
export const parsePlace = (v: unknown): BoardPlace | null => (v === 'active' || v === 'backlog' || v === 'archive' ? v : null);

/** The words a History row and a reply use. */
export const movedLine = (to: BoardPlace): string => `Moved to ${PLACE_LABEL[to]}.`;
