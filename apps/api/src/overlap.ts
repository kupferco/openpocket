// The heads-up text for overlapping tasks. The rule and the wording live in conflictengine.ts; this keeps the old entry point.
import { overlapsOf, overlapText } from './conflictengine.js';

export interface OtherWork { id: number; files: string[] }

export function overlapNote(mine: string[], others: OtherWork[]): string | null {
  return overlapText(overlapsOf(mine, others));
}
