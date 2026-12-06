// Where does a preview live? (OP #763) The one rule behind the workflow trigger, the API and the UI. Pure.
// Deploys go only to production (main), staging (staging) and a cloud preview the owner chose. A preview on the owner's
// machine creates nothing in the cloud; "cloud" is chosen per preview (a task's or a feature's), never by branch name.
import type { MachineStatus } from './placement.js';
import { PREVIEW_PLACE_CLOUD_TEXT, previewPlaceOnMachine, previewPlaceUnavailable } from './taskrules.js';

export type PreviewChoice = 'machine' | 'cloud';

export interface PreviewPlaceInput {
  /** The owner's choice for this preview. Null: follow the "Runs with" machine (a local machine means machine). */
  choice: PreviewChoice | null;
  /** The "Runs with" machine key: 'github', 'cloud' or 'machine:<id>'. */
  machineKey: string;
  machineLabel: string;
  /** Null for GitHub and cloud keys. */
  machineStatus: MachineStatus | null;
}

export interface PreviewPlace {
  where: PreviewChoice;
  /** Plain sentence for the box: "On Office Mac Air" / "In the cloud" / the unavailable reason. */
  text: string;
  /** The machine the preview is on is offline, asleep or disabled. */
  unavailable: boolean;
  /** Show "Show it in the cloud instead". */
  offerCloud: boolean;
  /** True only when a cloud service and database should exist for this preview. */
  cloudDeploy: boolean;
}

const WHY: Record<string, string> = { offline: 'offline', asleep: 'asleep', disabled: 'disabled' };

export function previewPlace(i: PreviewPlaceInput): PreviewPlace {
  const local = i.machineKey.startsWith('machine:');
  const where: PreviewChoice = i.choice ?? (local ? 'machine' : 'cloud');
  if (where === 'cloud') return { where, text: PREVIEW_PLACE_CLOUD_TEXT, unavailable: false, offerCloud: false, cloudDeploy: true };
  const why = i.machineStatus ? WHY[i.machineStatus] : undefined;
  if (why) return { where, text: previewPlaceUnavailable(i.machineLabel, why), unavailable: true, offerCloud: true, cloudDeploy: false };
  return { where, text: previewPlaceOnMachine(i.machineLabel), unavailable: false, offerCloud: false, cloudDeploy: false };
}

/** What changes in the cloud when the choice moves: creating only after "cloud", deleting service and database on the way back. */
export function cloudStep(from: PreviewPlace, to: PreviewPlace): 'create' | 'delete' | 'none' {
  if (!from.cloudDeploy && to.cloudDeploy) return 'create';
  if (from.cloudDeploy && !to.cloudDeploy) return 'delete';
  return 'none';
}

/** Does a run on this branch deploy anywhere? The workflows' `deploy` job condition, in code. A preview is built from a pull request, not a branch run. */
export function branchDeploys(i: { branch: string; event: string; mergeGroup?: boolean }): 'production' | 'staging' | 'none' {
  if (i.event === 'pull_request' || i.event === 'schedule' || i.mergeGroup) return 'none';
  if (i.branch === 'main') return 'production';
  if (i.branch === 'staging') return 'staging';
  return 'none';
}
