import { createElement, useEffect, useState } from 'react';
import { api } from './api';
import { redirectToRefs, resolveTaskParam } from './links';
import { idRef, rememberRef } from '../../api/src/taskref';

// The 3D viewer page (/viewer?task=<id>&path=<file>). It loads the model through OpenPocket's
// own file endpoint (session cookie, OpenPocket reads the private repo), so no token is in the URL.
// <model-viewer> does touch orbit, pinch zoom and two-finger pan, and keeps the file's colours.
export function Viewer() {
  const q = new URLSearchParams(location.search);
  // ?task= is a ref (OP-644) or an old internal id (links.ts); the viewer reads the file through the internal id.
  const [task, setTask] = useState(0);
  const [taskRef, setTaskRef] = useState('');
  useEffect(() => { void resolveTaskParam(q.get('task')).then((r) => { if (!r) return; if (r.ref) { rememberRef(r.id, r.ref); setTaskRef(r.ref); redirectToRefs({ task: { ref: r.ref } }); } setTask(r.id); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [path, setPath] = useState(q.get('path') ?? '');
  const [models, setModels] = useState<{ path: string; name: string }[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rev = q.get('v') ?? '';
  // A sketch's model: the public, unguessable sketch link serves the file, so no sign-in is needed.
  const sketch = q.get('sketch') ?? '';
  const name = q.get('name') ?? '';
  const sketchMode = /^[A-Za-z0-9_-]{6,32}$/.test(sketch) && /^\d{1,4}$/.test(rev) && !!name;
  const src = sketchMode
    ? `/sketch/${sketch}/${rev}/file/${encodeURIComponent(name)}`
    : `/api/tasks/${task}/file?path=${encodeURIComponent(path)}&v=${encodeURIComponent(rev)}`;

  useEffect(() => {
    if (!sketchMode && task > 0) api.taskModels(task).then((r) => setModels(r.task.models ?? [])).catch(() => {});
  }, [task, sketchMode]);

  useEffect(() => {
    let off = false;
    import('@google/model-viewer').then(() => !off && setReady(true)).catch(() => !off && setError('The 3D viewer could not load.'));
    return () => { off = true; };
  }, []);

  if (!sketchMode && task === 0 && q.get('task')) return <p className="muted">Loading…</p>;
  if (!sketchMode && (!Number.isInteger(task) || task < 1 || !path)) return <p role="alert">This viewer link is incomplete.</p>;
  return (
    <div className="viewer">
      <div className="row viewer-head">
        {sketchMode ? <a href={`/sketch/${sketch}/${rev}`}>← Sketch</a> : <a href={`/?task=${encodeURIComponent(taskRef || String(task))}`}>← Task {taskRef || idRef(Number(task))}</a>}
        <strong className="viewer-name">{(sketchMode ? name : path).split('/').pop()}</strong>
      </div>
      {!sketchMode && models.length > 1 && (
        <label className="viewer-pick">Model{' '}
          <select value={path} onChange={(e) => { setError(null); setPath(e.target.value); history.replaceState(null, '', `/viewer?task=${encodeURIComponent(taskRef || String(task))}&path=${encodeURIComponent(e.target.value)}&v=${encodeURIComponent(rev)}`); }}>
            {models.map((m) => <option key={m.path} value={m.path}>{m.name}</option>)}
          </select>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {ready && createElement('model-viewer', {
        key: src, src, alt: `3D model ${sketchMode ? name : path}`, 'camera-controls': '', 'touch-action': 'none', 'shadow-intensity': '1',
        exposure: '1', class: 'viewer-model',
        onError: () => setError('The model could not be loaded. It may have been removed from the branch.'),
      })}
      {!ready && !error && <p className="muted">Loading the 3D viewer…</p>}
      <p className="muted small">Drag to turn, pinch or scroll to zoom, two fingers to move.</p>
    </div>
  );
}
