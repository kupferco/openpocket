// The project's default machine (OP #774): one select and one toggle, written as the existing placement preset and list.
import { useState } from 'react';
import { api, type Machine, type Placement } from './api';

export function DefaultMachine({ projectId, projectName, placement, machines, onChange }: { projectId: number; projectName: string; placement: Placement; machines: Machine[]; onChange: (p: Placement) => void }) {
  const [err, setErr] = useState('');
  const mine = machines.filter((m) => m.kind === 'local_agent' && !m.disabled && m.allowedProjects.includes(projectId));
  const d = placement.default;
  const save = async (machineId: number | null, fallback: boolean) => { setErr(''); try { onChange(await api.setDefaultMachine(projectId, machineId, fallback)); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="default-machine">
      <label>Default machine{' '}
        <select aria-label={`${projectName} default machine`} value={d.machineId === null ? '' : String(d.machineId)} onChange={(e) => void save(e.target.value === '' ? null : Number(e.target.value), d.fallback)}>
          <option value="">GitHub</option>
          {mine.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>
      {d.machineId !== null && (
        <label className="small"> <input type="checkbox" checked={d.fallback} onChange={(e) => void save(d.machineId, e.target.checked)} /> Use GitHub when it is offline</label>
      )}
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
