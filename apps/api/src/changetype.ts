// What kind of change a pull request is, decided by OpenPocket for every project.
// Riskiest wins: database > app > pipeline > repo. The lesser parts are kept
// so the plain summary can say "Also updated the README."
import { matchesPath } from './deployable.js';

export type ChangeType = 'app' | 'database' | 'pipeline' | 'repo';

export const CHANGE_TYPES: ChangeType[] = ['database', 'app', 'pipeline', 'repo'];

const DATABASE = /(\.sql$)|(^|\/)(migrations?|migrate|prisma|drizzle|db\/migrate)\//i;
export const isDatabaseFile = (f: string): boolean => DATABASE.test(f);
const PIPELINE = /(^\.github\/)|(^|\/)(Dockerfile[^/]*|\.dockerignore|cloudbuild[^/]*\.ya?ml|app\.yaml|\.firebaserc|render\.yaml|fly\.toml|Procfile|deploy[^/]*\.(sh|ya?ml))$|(^|\/)(scripts\/deploy[^/]*)$/i;
// CAD models, drawings and their renders run nowhere: OpenPocket shows them in its 3D viewer.
const REPO = /(\.(md|mdx|txt|rst|glb|gltf|stl|step|stp|dxf|dwg)$)|(^|\/)renders?\/.*\.png$|(^|\/)(docs?|notes?)\/|(^|\/)(LICENSE|LICENCE|COPYING|NOTICE|AUTHORS|CODEOWNERS|CONTRIBUTING|CHANGELOG|\.gitignore|\.gitattributes|\.editorconfig)[^/]*$/i;

export interface ChangeInput {
  files: string[];
  // A preview was reported for the branch: something runs, so it is an app change.
  hasPreview: boolean;
  // The project's "app paths" and the deploy workflows' path filters: files under them run somewhere.
  appPaths: string[];
  workflowPaths: string[];
}

export interface Classified { type: ChangeType; also: ChangeType[] }

const fileType = (f: string, i: ChangeInput): ChangeType => {
  if (DATABASE.test(f)) return 'database';
  if (PIPELINE.test(f)) return 'pipeline';
  if (!REPO.test(f)) return 'app';
  return matchesPath(f, i.appPaths) || matchesPath(f, i.workflowPaths) ? 'app' : 'repo';
};

// null when there are no files to judge.
export function classifyChange(i: ChangeInput): Classified | null {
  if (i.files.length === 0) return null;
  const found = new Set(i.files.map((f) => fileType(f, i)));
  if (i.hasPreview && found.has('repo') && found.size === 1) found.clear(), found.add('app');
  const type = CHANGE_TYPES.find((t) => found.has(t))!;
  return { type, also: CHANGE_TYPES.filter((t) => t !== type && found.has(t)) };
}

// Does it run on a server? Only repo-only changes are no.
export const runsSomewhere = (t: ChangeType): boolean => t !== 'repo';
