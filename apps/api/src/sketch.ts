import { taskLabel } from './taskref.js';
import { getPrefs, shouldPush } from './notifyprefs.js';
import { addActivity } from './repos/activity.js';
import { config } from './config.js';
import { pool } from './db.js';
import { redact } from './redact.js';
import * as github from './github.js';
import { notify } from './notify.js';
import { startTask } from './service.js';
import type { Task } from './repos/tasks.js';
import { getProject } from './repos/projects.js';
import {
  addVersion, allSketchesForSweep, claimKept, releaseClaim, linkTask, setSketchState, deleteSketchRow, getSketch, getVersion, insertSketch, listSketchRows, markNotice,
  versionArtifacts, versionNumbers, type Artifact, type Sketch,
} from './repos/sketches.js';
import { adviseWiring } from './sketchwiring.js';
import { cadRenderEnabled, renderCad } from './cadrender.js';
import { deleteObject, getObject, putObject, storageEnabled } from './storage.js';
import {
  draftBranch, draftNote, realBrief, realTitle, type RealSketch, expiryAction, SOURCE_FILES, isKind, MAX_ARTIFACT_BYTES, MAX_SOURCE_CHARS, newSketchId, overCap, sketchLink, VERSION_SOFT_CAP, type SketchKind,
} from './sketchrules.js';

// Sketches live in the conversation: no run, branch, PR, checks, task number or notification
// while iterating. The one notification is the notice before a kept draft's branch is deleted.

export interface ArtifactInput { name: string; contentType: string; base64: string }
export type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };
const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

const safeName = (n: string) => n.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'file';

async function storeArtifacts(sketchId: string, version: number, inputs: ArtifactInput[]): Promise<Artifact[] | string> {
  if (!inputs.length) return [];
  if (!storageEnabled()) return 'Image and 3D files can\'t be stored here: no sketch bucket is configured (SKETCH_BUCKET).';
  const out: Artifact[] = [];
  for (const a of inputs) {
    const data = Buffer.from(a.base64, 'base64');
    if (data.length > MAX_ARTIFACT_BYTES) return `${a.name} is larger than ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB.`;
    const key = `sketches/${sketchId}/v${version}/${safeName(a.name)}`;
    await putObject(key, data, a.contentType);
    out.push({ name: safeName(a.name), key, contentType: a.contentType, bytes: data.length });
  }
  return out;
}

function checkSource(source: string): string | null {
  if (!source.trim()) return 'A sketch version needs its source (HTML, CadQuery script or text).';
  if (source.length > MAX_SOURCE_CHARS) return `The source is longer than ${MAX_SOURCE_CHARS} characters.`;
  return null;
}

// CAD: when the caller passed no files, OpenPocket renders the script itself (four views and a GLB).
async function withRenders(kind: SketchKind, source: string, files: ArtifactInput[]): Promise<Outcome<ArtifactInput[]>> {
  if (kind !== 'cad' || files.length) return { ok: true, value: files };
  if (!cadRenderEnabled()) return { ok: true, value: files };
  return renderCad(source);
}

async function addStored(sketch: Sketch, instruction: string, source: string, files: ArtifactInput[]): Promise<Outcome<number>> {
  const bad = checkSource(source);
  if (bad) return fail(bad);
  // Reserve the number first, then store files under it; if storing fails the version stays without them.
  const clean = redact(source);
  const placeholder = await addVersion(sketch.id, instruction, clean, []);
  const stored = await storeArtifacts(sketch.id, placeholder, files);
  if (typeof stored === 'string') {
    await removeVersionRow(sketch.id, placeholder);
    return fail(stored);
  }
  if (stored.length) await setArtifacts(sketch.id, placeholder, stored);
  return { ok: true, value: placeholder };
}

async function removeVersionRow(id: string, version: number): Promise<void> {
  await pool.query('DELETE FROM sketch_versions WHERE sketch_id = $1 AND version = $2', [id, version]);
  await pool.query('UPDATE sketches SET current_version = GREATEST(0, current_version - 1) WHERE id = $1 AND current_version = $2', [id, version]);
}
async function setArtifacts(id: string, version: number, a: Artifact[]): Promise<void> {
  await pool.query('UPDATE sketch_versions SET artifacts = $3 WHERE sketch_id = $1 AND version = $2', [id, version, JSON.stringify(a)]);
}

export async function startSketch(input: {
  project: number; kind: string; title: string; brief: string; source: string; before?: string; artifacts?: ArtifactInput[]; userId?: number;
}): Promise<Outcome<{ sketch: Sketch; version: number; link: string; advice: string | null }>> {
  if (!isKind(input.kind)) return fail(`Sketch kind must be cad, ui or copy, not "${input.kind}".`);
  const project = await getProject(input.project, input.userId);
  if (!project) return fail('Unknown project.');
  if (!project.enabled) return fail(`${project.name} is switched off.`);
  if (!project.sketchKinds.includes(input.kind)) return fail(`${project.name} does not offer ${input.kind} sketches. Offered: ${project.sketchKinds.join(', ') || 'none'}.`);
  const bad = checkSource(input.source);
  if (bad) return fail(bad);
  const files = await withRenders(input.kind, input.source, input.artifacts ?? []);
  if (!files.ok) return files;
  const sketch = await insertSketch({ id: newSketchId(), projectId: project.id, userId: project.userId, kind: input.kind as SketchKind, title: input.title.trim().slice(0, 120) || 'Sketch', brief: redact(input.brief), before: input.kind === 'copy' ? redact((input.before ?? '').slice(0, MAX_SOURCE_CHARS)) : '' });
  const v = await addStored(sketch, input.brief, input.source, files.value);
  if (!v.ok) {
    await deleteSketchRow(sketch.id);
    return v;
  }
  const fresh = (await getSketch(sketch.id))!;
  // Advice only: the sketch is made either way.
  const advice = await adviseWiring(input.brief);
  return { ok: true, value: { sketch: fresh, version: v.value, link: sketchLink(config.publicUrl, sketch.id, v.value), advice } };
}

// `confirmOverCap`: the owner agreed to go past the soft cap.
export async function reviseSketch(input: {
  id: string; instruction: string; source: string; artifacts?: ArtifactInput[]; confirmOverCap?: boolean;
}): Promise<Outcome<{ sketch: Sketch; version: number; link: string }>> {
  const sketch = await getSketch(input.id);
  if (!sketch) return fail(`There's no sketch ${input.id}.`);
  if (sketch.state === 'made_real') return fail('That sketch was already made into a task.');
  if (overCap(sketch.currentVersion, !!input.confirmOverCap)) {
    return fail(`This sketch is at ${sketch.currentVersion} versions, the soft cap is ${VERSION_SOFT_CAP}. Ask the owner whether to go on, then call again with confirm_over_cap.`);
  }
  const files = await withRenders(sketch.kind, input.source, input.artifacts ?? []);
  if (!files.ok) return files;
  const v = await addStored(sketch, input.instruction, input.source, files.value);
  if (!v.ok) return v;
  const fresh = (await getSketch(sketch.id))!;
  return { ok: true, value: { sketch: fresh, version: v.value, link: sketchLink(config.publicUrl, sketch.id, v.value) } };
}

export async function showSketch(id: string, version?: number) {
  const sketch = await getSketch(id);
  if (!sketch) return null;
  const v = version ?? sketch.currentVersion;
  const row = await getVersion(id, v);
  if (!row) return { sketch, versions: await versionNumbers(id), version: null, link: null };
  return { sketch, versions: await versionNumbers(id), version: row, link: sketchLink(config.publicUrl, id, v) };
}

// Keeps one version: writes drafts/<id>-<slug>/ (source, files, SKETCH.md) on a drafts/* branch from the
// default branch through the GitHub API. No run, no PR; drafts/* deploys nowhere. Keeping again moves to another version.
export async function keepSketch(id: string, version?: number): Promise<Outcome<{ sketch: Sketch; version: number; branch: string; files: string[] }>> {
  const sketch = await getSketch(id);
  if (!sketch) return fail(`There's no sketch ${id}.`);
  if (sketch.state === 'made_real') return fail('That sketch was already made into a task.');
  const v = version ?? sketch.currentVersion;
  const row = await getVersion(id, v);
  if (!row) return fail(`"${sketch.title}" has no version ${v}.`);
  const project = await getProject(sketch.projectId);
  if (!project) return fail('Unknown project.');
  if (!project.enabled) return fail(`${project.name} is switched off.`);
  if (config.isPreview || config.environment !== 'production') return fail('Keeping writes to GitHub, which this copy of OpenPocket may not do.');
  const repo = { owner: project.repoOwner, name: project.repoName };
  const info = await github.getRepo(repo);
  if (!info) return fail(`Can't reach ${project.repoOwner}/${project.repoName} on GitHub.`);

  const branch = sketch.draftBranch ?? draftBranch(sketch.id, sketch.title);
  const folder = `${branch}/`;
  const sourceFile = SOURCE_FILES[sketch.kind];
  const message = `OpenPocket sketch: keep "${sketch.title}" version ${v}`;
  const written: string[] = [];
  try {
    await github.ensureBranch(repo, branch, info.defaultBranch);
    await github.putFile(repo, folder + sourceFile, branch, row.source, message);
    written.push(sourceFile);
    for (const a of row.artifacts) {
      const data = storageEnabled() ? await getObject(a.key) : null;
      if (!data) return fail(`The file ${a.name} is no longer in storage, so the draft wasn't kept.`);
      await github.putFileBytes(repo, folder + a.name, branch, data, message);
      written.push(a.name);
    }
    await github.putFile(repo, folder + 'SKETCH.md', branch, draftNote({
      title: sketch.title, kind: sketch.kind, brief: sketch.brief, version: v, instruction: row.instruction, sourceFile, files: [...written, 'SKETCH.md'],
    }), message);
  } catch (err) {
    return fail(`Couldn't keep the sketch: ${(err as Error).message}`);
  }
  await setSketchState(sketch.id, 'kept', { keptVersion: v, draftBranch: branch });
  const fresh = (await getSketch(sketch.id))!;
  return { ok: true, value: { sketch: fresh, version: v, branch, files: [...written, 'SKETCH.md'] } };
}

// Makes one or more sketches real: keeps any that are not kept yet, puts the drafts on one branch (several are merged
// into a combined drafts branch), and starts ONE normal change task from it. The brief comes from each draft's SKETCH.md.
export async function makeSketchReal(ids: string[], extra = ''): Promise<Outcome<{ task: Task; sketches: Sketch[] }>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return fail('Say which sketch to make real.');
  if (config.isPreview || config.environment !== 'production') return fail('Making a sketch real writes to GitHub, which this copy of OpenPocket may not do.');
  let list: Sketch[] = [];
  for (const id of unique) {
    const s = await getSketch(id);
    if (!s) return fail(`There's no sketch ${id}.`);
    if (s.state === 'made_real') return fail(`"${s.title}" was already made into task ${taskLabel(s.taskId)}.`);
    list.push(s);
  }
  if (new Set(list.map((s) => s.projectId)).size > 1) return fail('Sketches from different projects can\'t become one task.');
  const project = await getProject(list[0]!.projectId);
  if (!project) return fail('Unknown project.');
  if (!project.enabled) return fail(`${project.name} is switched off.`);
  for (const s of list) {
    if (s.state === 'kept' && s.keptVersion && s.draftBranch) continue;
    const k = await keepSketch(s.id);
    if (!k.ok) return k;
  }
  list = (await Promise.all(list.map((s) => getSketch(s.id)))).filter((s): s is Sketch => !!s);
  const won = await claimKept(list.map((s) => s.id));
  if (won.length !== list.length) {
    await releaseClaim(won);
    return fail('One of those sketches was made real just now.');
  }
  const repo = { owner: project.repoOwner, name: project.repoName };
  try {
    let base = list[0]!.draftBranch!;
    if (list.length > 1) {
      // Draft folders never overlap, so merging the drafts branches gives one tree with all of them.
      base = draftBranch(newSketchId(), `combined ${realTitle(list)}`);
      await github.ensureBranch(repo, base, project.defaultBranch);
      for (const s of list) {
        const m = await github.mergeBranch(repo, base, s.draftBranch!, `OpenPocket sketch: add draft "${s.title}"`);
        if (m.result === 'conflict' || m.result === 'error') throw new Error(`Couldn't combine the drafts: ${m.message ?? 'conflict'}`);
      }
    }
    const parts: RealSketch[] = [];
    for (const s of list) {
      const note = await github.getFile(repo, `${s.draftBranch}/SKETCH.md`, s.draftBranch!).catch(() => null);
      parts.push({ id: s.id, title: s.title, kind: s.kind, version: s.keptVersion!, branch: s.draftBranch!, note: note?.text ?? '' });
    }
    const title = realTitle(list);
    const detail = `From ${list.length > 1 ? 'sketches' : 'sketch'}: ${list.map((s) => `"${s.title}" (kept version ${s.keptVersion})`).join(', ')}. Builds on ${base}.`;
    const task = await startTask(project, title, realBrief(parts, extra), [], false, 'change', undefined, { baseBranch: base, sketchId: list[0]!.id, detail });
    await linkTask(list.map((s) => s.id), task.id);
    return { ok: true, value: { task, sketches: list } };
  } catch (err) {
    await releaseClaim(list.map((s) => s.id));
    return fail(`Couldn't make the sketch real: ${(err as Error).message}`);
  }
}

export const listSketches = (projectId?: number) => listSketchRows(projectId);

async function purgeFiles(id: string): Promise<void> {
  if (!storageEnabled()) return;
  for (const a of await versionArtifacts(id)) {
    await deleteObject(a.key).catch((err) => console.error('sketch file delete failed', a.key, err));
  }
}

export async function discardSketch(id: string): Promise<Outcome<Sketch>> {
  const sketch = await getSketch(id);
  if (!sketch) return fail(`There's no sketch ${id}.`);
  if (sketch.state === 'made_real') return fail('That sketch was made into a task; it goes with the task.');
  await purgeFiles(id);
  await deleteSketchRow(id);
  return { ok: true, value: sketch };
}

// Sweep: unkept sketches 3 days after last activity; kept-but-unused ones 30 days after keeping,
// with a notice 3 days before and the drafts branch deleted with them.
export async function sweepSketches(now = Date.now()): Promise<{ deleted: number; noticed: number }> {
  let deleted = 0, noticed = 0;
  for (const s of await allSketchesForSweep()) {
    const action = expiryAction({ state: s.state, lastActivityAt: Date.parse(s.lastActivityAt), keptAt: s.keptAt ? Date.parse(s.keptAt) : null, noticeAt: s.expiryNoticeAt ? Date.parse(s.expiryNoticeAt) : null }, now);
    if (action === 'none') continue;
    try {
      if (action === 'notice') {
        const prefs = await getPrefs();
        const text = `The kept sketch "${s.title}" was never made into a task and goes in 3 days, with its drafts branch. Make it real before then to keep it.`;
        const send = shouldPush(true, prefs, 'draft_deleted');
        if (send) await notify(`Draft "${s.title}" will be deleted soon`, text);
        await addActivity({ projectId: s.projectId, kind: 'info', title: `Draft "${s.title}" will be deleted soon${send ? '' : ' (not pushed)'}`, body: send ? text : 'Not pushed: the draft warning is switched off in notification settings.', pushed: send }).catch(() => {});
        await markNotice(s.id);
        noticed++;
        continue;
      }
      if (action === 'delete_kept' && s.draftBranch) {
        const project = await getProject(s.projectId);
        if (project) await github.deleteBranch({ owner: project.repoOwner, name: project.repoName }, s.draftBranch);
      }
      await purgeFiles(s.id);
      await deleteSketchRow(s.id);
      deleted++;
    } catch (err) {
      console.error(`sketch sweep of ${s.id} failed`, err);
    }
  }
  return { deleted, noticed };
}
