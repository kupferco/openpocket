// Project Approvals tab and the invite modal (OP #498). Approvals: which steps a project needs and who can approve each;
// every step needs one approval from any of its approvers. Invites: by email, people join as guests until an admin promotes them.
import { useCallback, useEffect, useState } from 'react';
import { api, type ApprovalLeg, type InviteRow, type Project, type ProjectApprovals } from './api';
import { Btn, Check, Inline, Modal, Setting, Toggle } from './ui/ui';

const STEP_NAMES = ['Tech', 'Design', 'Business'];

export function ProjectApprovalsSection({ project }: { project: Project }) {
  const [data, setData] = useState<ProjectApprovals | null>(null);
  const [error, setError] = useState('');
  const [invite, setInvite] = useState(false);
  useEffect(() => void api.projectApprovals(project.id).then(setData).catch((e: Error) => setError(e.message)), [project.id]);
  const save = useCallback(async (environment: 'staging' | 'prod', legs: { label: string; userIds: number[] }[], fourEyes?: boolean) => {
    setError('');
    try { setData(await api.saveProjectApprovals(project.id, { environment, legs, fourEyes })); } catch (e) { setError((e as Error).message); }
  }, [project.id]);
  if (!data) return error ? <p className="warn">{error}</p> : null;
  const prod = data.environments.find((e) => e.environment === 'prod')!;
  const toggleStep = (leg: ApprovalLeg, on: boolean) => {
    const legs = prod.legs.map((l) => ({ label: l.label, userIds: l.userIds }));
    if (on) legs.push({ label: STEP_NAMES[leg.leg - 1] ?? `Step ${leg.leg}`, userIds: [] });
    void save('prod', legs);
  };
  const setApprovers = (leg: ApprovalLeg, userId: number, on: boolean) => {
    const legs = prod.legs.map((l) => ({ label: l.label, userIds: l.leg === leg.leg ? (on ? [...l.userIds, userId] : l.userIds.filter((u) => u !== userId)) : l.userIds }));
    void save('prod', legs);
  };
  const required = (i: number) => prod.legs.length > i;
  return (
    <div data-testid="project-approvals">
      <p className="tm-note first">{prod.summary} Each step needs one approval from any of its approvers. A step with nobody picked is approved by an organisation owner.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {STEP_NAMES.map((name, i) => {
        const leg = prod.legs[i];
        return (
          <Setting key={name} label={leg?.label ?? name} help={i === 0 ? 'Always needed.' : undefined}>
            <div className="tm-checks">
              <Check checked={required(i)} label="Needed" onChange={(on) => { if (!data.canEdit || i === 0 || (i > 0 && !required(i - 1)) || (required(i) && prod.legs.length > i + 1)) return; if (on) toggleStep({ leg: i + 1, label: name, userIds: [] }, true); else void save('prod', prod.legs.slice(0, i).map((l) => ({ label: l.label, userIds: l.userIds }))); }} />
              {leg && data.candidates.map((c) => (
                <Check key={c.userId} checked={leg.userIds.includes(c.userId)} label={<>{c.name} <span className="tm-note">{c.kind === 'owner' ? 'owner' : 'project member'}</span></>} onChange={(on) => data.canEdit && setApprovers(leg, c.userId, on)} />
              ))}
            </div>
          </Setting>
        );
      })}
      <Setting label="Four eyes" help="Someone other than the author approves (when there are 2 or more approvers).">
        <Toggle on={data.fourEyes} label="Four eyes" onChange={(v) => data.canEdit && void save('prod', prod.legs.map((l) => ({ label: l.label, userIds: l.userIds })), v)} />
      </Setting>
      {data.canEdit && (
        <Setting label="Templates" help={data.templates.length ? data.templates.map((t) => `${t.name} (${t.legs.map((l) => l.label).join(' + ')})`).join(', ') : 'Save these steps to reuse them.'}>
          <Inline label="Template name" placeholder="Save as template…" value="" onSave={(v) => { const n = v.trim(); if (n) void api.saveApprovalTemplate(project.id, n).then(setData, (e: Error) => setError(e.message)); }} />
        </Setting>
      )}
      {data.canEdit && <div className="tm-after"><Btn icon="plus" onClick={() => setInvite(true)}>Invite someone</Btn></div>}
      {invite && <InviteModal project={project} onClose={() => setInvite(false)} />}
    </div>
  );
}

export function InviteModal({ project, onClose }: { project: Project; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('contributor');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [list, setList] = useState<InviteRow[]>([]);
  const load = useCallback(() => void api.projectInvites(project.id).then(setList, () => undefined), [project.id]);
  useEffect(load, [load]);
  const send = async () => {
    setError(''); setNote('');
    try {
      const r = await api.inviteToProject(project.id, email.trim(), role);
      setNote(r.emailed ? `Invitation sent to ${email.trim()}.` : `Email is not set up, so nothing was sent. Share this link yourself: ${r.link}`);
      setEmail(''); load();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Modal title={`Invite to ${project.name}`} onClose={onClose}>
      <div className="tm-org-flow">
        <label className="tm-fl">Email
          <input autoFocus type="email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void send(); }} />
        </label>
        <label className="tm-fl">Role on this project
          <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="viewer">Viewer: looks and comments</option>
            <option value="contributor">Contributor: starts and steers tasks</option>
            <option value="project_admin">Project admin</option>
          </select>
        </label>
        <p className="tm-note">They join as a guest: they see only this project. An owner or admin can promote them to a full member later (Users page).</p>
        {error && <p className="error" role="alert">{error}</p>}
        {note && <p role="status">{note}</p>}
        <Btn primary disabled={!email.trim()} onClick={() => void send()}>Send invitation</Btn>
        {list.length > 0 && (
          <ul className="tm-note">
            {list.map((i) => (
              <li key={i.id}>{i.email}, {i.projectRole}: {i.state}
                {i.state === 'pending' && <> <button type="button" className="ghost small" onClick={() => void api.revokeInvite(i.id).then(load)}>Cancel</button></>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

export function AcceptInvite({ token }: { token: string }) {
  const [msg, setMsg] = useState('Joining…');
  const [done, setDone] = useState(false);
  useEffect(() => {
    api.acceptInvite(token).then(
      (r) => { setMsg(r.guest ? 'You joined as a guest. You can see the project you were invited to.' : 'You were added to the project.'); setDone(true); },
      (e: Error) => setMsg(e.message),
    );
  }, [token]);
  return <section><h2>Invitation</h2><p role="status">{msg}</p>{done && <a className="button" href="/">Open OpenPocket</a>}</section>;
}
