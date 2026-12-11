// Profile menu, organisation switcher, workspaces and the profile page (OP #496, part 2 of the team UI, plan #482).
// Built on the shared design system (ui/ui.tsx). The current organisation is a cookie the API checks, so switching
// reloads the page: everything on screen belongs to one organisation.
import { useCallback, useEffect, useState } from 'react';
import { api, type CodingKey, type HistoryItem, type MyOrg, type NotifyChannels, type OrgMember, type PolicyState, type Profile, type WeekCount, type WorkspaceRow } from './api';
import { Btn, Group, Icon, IconBtn, Inline, MenuItem, Modal, Page, Pop, Row, Setting, Slide, useMobile } from './ui/ui';

const initials = (name: string): string => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
const ROLE_LABEL: Record<string, string> = { owner: 'Owner', admin: 'Admin', guest: 'Guest', contributor: 'Member', viewer: 'Viewer' };
const ROLE_CHOICES = ['owner', 'admin', 'contributor', 'viewer', 'guest'];
export const roleLabel = (r: string): string => ROLE_LABEL[r] ?? r;
const isManager = (role: string | undefined): boolean => role === 'owner' || role === 'admin';

// The design system's styles hang off a `.tm` ancestor; this host gives them one without drawing a page.
function Host({ children }: { children: React.ReactNode }) {
  return <div className="tm tm-host">{children}</div>;
}

function Face({ name, size = 'm' }: { name: string; size?: 's' | 'm' | 'l' }) {
  return <span className={`tm-av ${size}`} style={{ background: '#6d6b66' }} aria-hidden="true">{initials(name)}</span>;
}

// onSetupGuide is set for hosted (GitHub) users: it replays the first-run tooltip tour on the board.
// tourOpen: the first-run tour holds the menu open on its "Your admin" step (FirstRunPage.tsx BoardTour).
export function ProfileMenu({ onProfile, onAdmin, onSignOut, onSetupGuide, version, tourOpen }: { onProfile: () => void; onAdmin: () => void; onSignOut: () => void; onSetupGuide?: () => void; version: number; tourOpen?: boolean }) {
  const mobile = useMobile();
  const [picked, setOpen] = useState(false);
  const open = picked || !!tourOpen;
  const [orgsOpen, setOrgsOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const [createOrg, setCreateOrg] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceRow | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  const [spaces, setSpaces] = useState<WorkspaceRow[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    void api.profile().then(setProfile, () => undefined);
    void api.myOrgs().then(setOrgs, () => undefined);
    void api.workspaces().then(setSpaces, () => undefined);
  }, []);
  useEffect(load, [load, version]);
  const org = orgs.find((o) => o.current);
  const admin = isManager(org?.role);
  const close = () => { setOpen(false); setOrgsOpen(false); setWsOpen(false); };

  // The org popover closes on a click outside it or Escape (Escape closes only the popover, not the menu).
  useEffect(() => {
    if (!orgsOpen || mobile) return;
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.tm-swap')) setOrgsOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setOrgsOpen(false); } };
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key, true); };
  }, [orgsOpen, mobile]);

  const pick = async (id: number) => {
    try { await api.switchOrg(id); window.location.reload(); } catch (e) { setError((e as Error).message); }
  };
  const OrgList = () => (
    <div className="tm-orgpop" role="menu" aria-label="Organisations">
      <small className="tm-orgh">Switch organisation</small>
      {orgs.map((o) => (
        <MenuItem key={o.id} onClick={o.current ? undefined : () => void pick(o.id)} trail={o.current ? <Icon n="check" size={14} /> : undefined}>{o.name}</MenuItem>
      ))}
      <hr />
      <MenuItem icon="plus" onClick={() => { close(); setCreateOrg(true); }}>Create organisation</MenuItem>
    </div>
  );
  const name = profile?.name ?? '';
  return (
    <Host>
      <span className="tm-anchor">
        <button type="button" className="tm-avbtn" aria-label="Account menu" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}><Face name={name} /></button>
        {open && (
          <Pop onClose={close} sheet={mobile} className="tm-menu tm-profile-menu">
            <div className="tm-hd">
              <div className="tm-mh">
                <Face name={name} size="l" />
                <span className="grow"><b>{name}</b><small>{org?.name}</small>{profile?.email && <small>{profile.email}</small>}</span>
                <span className="tm-swap">
                  <IconBtn n="swap" tip="Switch org" on={orgsOpen} onClick={() => setOrgsOpen(!orgsOpen)} />
                  {orgsOpen && !mobile && <OrgList />}
                </span>
              </div>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <MenuItem icon="user" onClick={() => { close(); onProfile(); }}>Profile</MenuItem>
            <MenuItem icon="grid" onClick={() => setWsOpen(!wsOpen)} trail={<span className={`tm-chv${wsOpen ? ' open' : ''}`}><Icon n="chev" size={14} /></span>}>Workspaces</MenuItem>
            <Slide open={wsOpen}>
              <div className="tm-acc" aria-label="Workspaces">
                {spaces.map((w) => <MenuItem key={w.id} onClick={() => { close(); setWorkspace(w); }} trail={<small>{w.projects.length}</small>}>{w.name}</MenuItem>)}
              </div>
            </Slide>
            {admin && <MenuItem icon="gear" tour="menu-admin" onClick={() => { close(); onAdmin(); }}>Admin</MenuItem>}
            {onSetupGuide && <MenuItem icon="check" onClick={() => { close(); onSetupGuide(); }}>Setup guide</MenuItem>}
            <hr />
            <MenuItem icon="out" danger onClick={() => { close(); onSignOut(); }}>Sign out</MenuItem>
          </Pop>
        )}
        {open && orgsOpen && mobile && <Pop onClose={() => setOrgsOpen(false)} sheet className="tm-orgsheet"><OrgList /></Pop>}
      </span>
      {createOrg && <CreateOrgModal onClose={() => setCreateOrg(false)} />}
      {workspace && <WorkspaceModal ws={workspace} canEdit={admin} onClose={() => setWorkspace(null)} onChanged={load} />}
    </Host>
  );
}

export function CreateOrgModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try { await api.createOrg(name.trim()); window.location.reload(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <Modal title="Create organisation" onClose={onClose}>
      <div className="tm-org-flow">
        <label className="tm-fl">Organisation name
          <input autoFocus aria-label="Organisation name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />
        </label>
        <p className="tm-note">It starts with one workspace named like it. You are its owner and can invite people afterwards.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <Btn primary disabled={!name.trim() || busy} onClick={() => void submit()}>Create organisation</Btn>
      </div>
    </Modal>
  );
}

// A workspace groups projects inside the organisation. Moving projects between workspaces or organisations comes later.
export function WorkspaceModal({ ws, canEdit, onClose, onChanged }: { ws: WorkspaceRow | null; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const [name, setName] = useState(ws?.name ?? '');
  const [error, setError] = useState('');
  const save = async (v: string) => {
    setError('');
    try {
      if (ws) await api.renameWorkspace(ws.id, v);
      else await api.createWorkspace(v);
      onChanged();
      if (!ws) onClose();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Modal title={ws ? `Workspace · ${ws.name}` : 'New workspace'} onClose={onClose}>
      {ws ? (
        <>
          <Setting label="Name">{canEdit ? <Inline label="workspace name" value={ws.name} onSave={(v) => v && void save(v)} /> : <span className="tm-val">{ws.name}</span>}</Setting>
          <Setting label="Projects" help="Each app is a project.">
            {ws.projects.length ? <ul className="tm-plain">{ws.projects.map((p) => <li key={p.id}>{p.name}</li>)}</ul> : <span className="tm-val">None yet</span>}
          </Setting>
          <Setting label="Move projects" help="Moving a project to another workspace or organisation is not available yet.">
            <span data-tip="Coming later"><Btn disabled>Coming later</Btn></span>
          </Setting>
        </>
      ) : (
        <div className="tm-org-flow">
          <label className="tm-fl">Workspace name
            <input autoFocus aria-label="Workspace name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) void save(name.trim()); }} />
          </label>
          <Btn primary disabled={!name.trim()} onClick={() => void save(name.trim())}>Create workspace</Btn>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </Modal>
  );
}

export function ProfilePage({ onBack, onSaved }: { onBack: () => void; onSaved: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [error, setError] = useState('');
  const mobile = useMobile();
  useEffect(() => {
    void api.profile().then(setProfile, (e: Error) => setError(e.message));
    void api.myOrgs().then(setOrgs, () => undefined);
    void api.orgMembers().then(setMembers, () => undefined);
  }, []);
  const rename = async (v: string) => {
    setError('');
    try { const r = await api.setProfileName(v); setProfile((p) => (p ? { ...p, name: r.name } : p)); onSaved(); } catch (e) { setError((e as Error).message); }
  };
  const org = orgs.find((o) => o.current);
  return (
    <Host>
      <Page title="Profile" narrow onBack={mobile ? onBack : undefined} backLabel="Tasks">
        {!mobile && <p><button type="button" className="ghost small" onClick={onBack}>← Tasks</button></p>}
        {error && <p className="error" role="alert">{error}</p>}
        {profile && (
          <>
            <Setting label="Name" help="Shown in the menu and to your teammates."><Inline label="name" value={profile.name} onSave={(v) => v && void rename(v)} /></Setting>
            {profile.login !== 'owner' && <Setting label="Sign-in"><span className="tm-val">{profile.login}</span></Setting>}
            {profile.email && <Setting label="Email"><span className="tm-val">{profile.email}</span></Setting>}
            <ProfileKeys />
          </>
        )}
        <h2>Organisations</h2>
        {orgs.map((o) => <Setting key={o.id} label={o.name} help={o.current ? 'Current organisation' : undefined}><span className="tm-val">{roleLabel(o.role)}</span></Setting>)}
        {members.length > 1 && (
          <>
            <h2>People in {org?.name}</h2>
            {members.map((m) => <Setting key={m.userId} label={m.name} help={m.email ?? m.login}><span className="tm-val">{roleLabel(m.role)}</span></Setting>)}
          </>
        )}
      </Page>
    </Host>
  );
}

// OP #787: the user's own ntfy topic and Claude API key (hosted instance only; a personal instance keeps its own settings and shows nothing here).
function ProfileKeys() {
  const [key, setKey] = useState<CodingKey | null>(null);
  const [ch, setCh] = useState<NotifyChannels | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    void api.codingKey().then(setKey, () => undefined);
    void api.notifyChannels().then(setCh, () => undefined);
  }, []);
  const run = async (f: () => Promise<void>) => { setError(''); try { await f(); } catch (e) { setError((e as Error).message); } };
  const showTopic = ch !== null && ch.rotatable && ch.topic;
  if (!showTopic && !key?.available) return null;
  return (
    <>
      <h2>Notifications and coding</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {showTopic && (
        <Setting label="ntfy topic" help="In the ntfy app, tap + and subscribe to this topic to get your notifications. Anyone who knows the topic can read them, so keep it private.">
          <Inline label="ntfy topic" mono value={ch.topic ?? ''} onSave={(v) => v && void run(async () => setCh(await api.setNotifyTopic(v)))} />
          <Btn small onClick={() => run(async () => setCh(await api.rotateNotifyTopic()))}>New random topic</Btn>
        </Setting>
      )}
      {key?.available && (
        <Setting label="Claude API key" help="Your own key pays for your coding runs and lifts the free monthly task limit. It is checked once and kept as a secret in your repositories; OpenPocket shows only that it is set. To use your Claude subscription instead, pair your own computer on the Machines page: runs there use the Claude you are logged in to on it.">
          <span className="tm-val">{key.set ? `Set, ends in ${key.last4}` : 'Not set'}</span>
          <input type="password" autoComplete="off" aria-label="Claude API key" placeholder={key.set ? 'Paste a new key to replace it' : 'sk-ant-api…'} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <Btn small primary disabled={!draft.trim()} onClick={() => run(async () => { const r = await api.saveCodingKey(draft); setDraft(''); setKey(r); })}>{key.set ? 'Replace' : 'Save'}</Btn>
          {key.set && <Btn small danger onClick={() => run(async () => setKey(await api.removeCodingKey()))}>Remove</Btn>}
        </Setting>
      )}
    </>
  );
}

// Admin area (managers only): rename the organisation and add workspaces.
export function AdminPage({ onSaved }: { onSaved: () => void }) {
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  const [spaces, setSpaces] = useState<WorkspaceRow[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceRow | 'new' | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    void api.myOrgs().then(setOrgs, () => undefined);
    void api.workspaces().then(setSpaces, () => undefined);
  }, []);
  useEffect(load, [load]);
  const org = orgs.find((o) => o.current);
  if (org && !isManager(org.role)) return <Host><Page title="Admin" narrow><p className="tm-note">Only owners and admins of {org.name} can use this page.</p></Page></Host>;
  return (
    <Host>
      <Page title="Admin" narrow>
        {error && <p className="error" role="alert">{error}</p>}
        {org && (
          <>
            <h2>Organisation</h2>
            <Setting label="Name"><Inline label="organisation name" value={org.name} onSave={(v) => { if (!v) return; setError(''); api.renameOrg(v).then(() => { load(); onSaved(); }, (e: Error) => setError(e.message)); }} /></Setting>
          </>
        )}
        <Policies />
        <h2>Legal</h2>
        <Setting label="Terms of service"><a href="/terms" target="_blank" rel="noreferrer">Read the terms</a></Setting>
        <Setting label="Privacy policy"><a href="/privacy" target="_blank" rel="noreferrer">Read the privacy policy</a></Setting>
        <h2>Workspaces</h2>
        {spaces.map((w) => <Setting key={w.id} label={w.name} help={`${w.projects.length} project${w.projects.length === 1 ? '' : 's'}`}><Btn onClick={() => setWorkspace(w)}>Open</Btn></Setting>)}
        <p><Btn primary icon="plus" onClick={() => setWorkspace('new')}>New workspace</Btn></p>
      </Page>
      {workspace && <WorkspaceModal ws={workspace === 'new' ? null : workspace} canEdit onClose={() => setWorkspace(null)} onChanged={() => { load(); onSaved(); }} />}
    </Host>
  );
}

// Org policies: enforce for every project, or let project admins decide. Four eyes cannot be turned on in a one-person org.
function Policies() {
  const [list, setList] = useState<PolicyState[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => { void api.orgPolicies().then(setList, (e: Error) => setError(e.message)); }, []);
  useEffect(load, [load]);
  const set = async (key: string, choice: string) => {
    setError('');
    try { await api.setOrgPolicy(key, choice); load(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      <h2>Policies</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {list.map((p) => (
        <Setting key={p.key} label={p.label} help={p.help}>
          <select aria-label={`${p.label} policy`} value={p.choice} onChange={(e) => void set(p.key, e.target.value)}>
            <option value="project">Project admins decide</option>
            <option value="on" disabled={p.blocked !== null}>Required for every project</option>
            <option value="off">Off for every project</option>
          </select>
          {p.blocked && p.choice !== 'on' && <small className="tm-note"> {p.blocked}</small>}
        </Setting>
      ))}
    </>
  );
}

// Users: list, change role, remove. The last owner stays, and there is no approver role (approvers come from the approval rules).
export function UsersPage({ onSaved }: { onSaved: () => void }) {
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    void api.myOrgs().then(setOrgs, () => undefined);
    void api.orgMembers().then(setMembers, (e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  const org = orgs.find((o) => o.current);
  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); load(); onSaved(); } catch (e) { setError((e as Error).message); }
  };
  if (org && !isManager(org.role)) return <Host><Page title="Users" narrow><p className="tm-note">Only owners and admins of {org.name} can use this page.</p></Page></Host>;
  return (
    <Host>
      <Page title="Users" narrow>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="tm-note">Approvers are named in each project's approval rules, so there is no approver role here.</p>
        {members.map((m) => (
          <Setting key={m.userId} label={m.name} help={m.email ?? m.login}>
            <select aria-label={`Role of ${m.name}`} value={m.role} onChange={(e) => void act(() => api.setMemberRole(m.userId, e.target.value))}>
              {(ROLE_CHOICES.includes(m.role) ? ROLE_CHOICES : [m.role, ...ROLE_CHOICES]).map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>{' '}
            <Btn danger onClick={() => { if (window.confirm(`Remove ${m.name} from ${org?.name ?? 'the organisation'}?`)) void act(() => api.removeMember(m.userId)); }}>Remove</Btn>
          </Setting>
        ))}
      </Page>
    </Host>
  );
}

// Analytics (admins and owners): tasks started and gone live per week. Plain bars, no chart library.
export function AnalyticsPage() {
  const [weeks, setWeeks] = useState<WeekCount[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void api.weeklyCounts().then(setWeeks, (e: Error) => setError(e.message)); }, []);
  const max = Math.max(1, ...(weeks ?? []).map((w) => Math.max(w.created, w.live)));
  return (
    <Host>
      <Page title="Analytics" narrow>
        {error && <p className="error" role="alert">{error}</p>}
        <h2>Tasks per week</h2>
        {weeks?.map((w) => (
          <div key={w.week} className="tm-weekrow">
            <small>{w.week}</small>
            <span className="tm-weekbar" style={{ width: `${(w.created / max) * 100}%`, background: '#6d6b66' }} title={`${w.created} started`} />
            <span className="tm-weekbar" style={{ width: `${(w.live / max) * 100}%`, background: '#2f7d4f' }} title={`${w.live} live`} />
            <small>{w.created} started, {w.live} live</small>
          </div>
        ))}
      </Page>
    </Host>
  );
}

// Admin area: left menu (managers only, reached from the avatar menu) with Overview and the pages built in OP #497.
export type AdminSection = 'overview' | 'users' | 'projects' | 'keys' | 'hosting' | 'usage' | 'machines' | 'history' | 'org';
const ADMIN_SECTIONS: { id: AdminSection; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'grid' },
  { id: 'users', label: 'People', icon: 'user' },
  { id: 'projects', label: 'Projects', icon: 'folder' },
  { id: 'keys', label: 'AI and keys', icon: 'gear' },
  { id: 'hosting', label: 'Planning', icon: 'gear' },
  { id: 'usage', label: 'Usage', icon: 'grid' },
  { id: 'machines', label: 'Machines', icon: 'grid' },
  { id: 'history', label: 'History', icon: 'grid' },
  { id: 'org', label: 'Organisation', icon: 'gear' },
];

function Overview() {
  const [weeks, setWeeks] = useState<WeekCount[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [spend, setSpend] = useState<{ used: number; limit: number } | null>(null);
  const [hooks, setHooks] = useState<{ projectId: number; text: string }[]>([]);
  useEffect(() => {
    void api.weeklyCounts().then(setWeeks, () => undefined);
    void api.orgMembers().then(setMembers, () => undefined);
    void api.usage().then((u) => setSpend({ used: u.limit.usedUsd, limit: u.limit.usd }), () => undefined);
    void api.webhookHealth().then(setHooks, () => undefined);
  }, []);
  const started = weeks.reduce((n, w) => n + w.created, 0);
  const live = weeks.reduce((n, w) => n + w.live, 0);
  const money = (n: number) => `$${Math.round(n)}`;
  return (
    <>
      {hooks.map((h) => <p key={h.projectId} className="tm-note" role="alert" data-testid="webhook-health">{h.text}</p>)}
      <div className="tm-stats" data-tour="admin-stats">
        <div className="tm-stat"><small>Tasks</small><b>{started}</b><span>{live} live</span></div>
        <div className="tm-stat"><small>People</small><b>{members.length}</b><span>in this organisation</span></div>
        <div className="tm-stat"><small>AI spend</small><b>{spend ? money(spend.used) : '…'}</b><span>{spend ? `of ${money(spend.limit)} monthly limit` : 'this month'}</span></div>
      </div>
      <AnalyticsPage />
    </>
  );
}

export function AdminShell({ section, onSection, onBack, onSaved, pages, startOpen }: { startOpen?: boolean; section: AdminSection; onSection: (s: AdminSection) => void; onBack: () => void; onSaved: () => void; pages: Partial<Record<AdminSection, React.ReactNode>> }) {
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  useEffect(() => { void api.myOrgs().then(setOrgs, () => undefined); }, []);
  const mobile = useMobile();
  // Phone: iOS-style stack. The list of sections, then one section pushed on top; browser back pops it.
  // `startOpen`: arrived from a link (History from a task or from Live), so the section is already pushed.
  const [pushed, setPushed] = useState(!!startOpen);
  useEffect(() => {
    if (startOpen) window.history.pushState({ adminSection: section }, '');
    const pop = () => setPushed(false);
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const org = orgs.find((o) => o.current);
  if (org && !isManager(org.role)) return <Host><Page title="Admin" narrow onBack={onBack} backLabel="Tasks"><p className="tm-note">Only owners and admins of {org.name} can use this page.</p></Page></Host>;
  const body = (): React.ReactNode => {
    switch (section) {
      case 'overview': return <Overview />;
      case 'users': return <UsersPage onSaved={onSaved} />;
      case 'history': return <>{pages.history}<OrgHistoryPage /></>;
      case 'org': return <AdminPage onSaved={onSaved} />;
      default: return pages[section] ?? null;
    }
  };
  if (mobile) {
    const label = ADMIN_SECTIONS.find((s) => s.id === section)?.label ?? 'Admin';
    if (pushed) {
      return <Host><div className="tm-adminm"><Page title={label} backLabel="Admin" onBack={() => window.history.back()}><div className="tm-content">{body()}</div></Page></div></Host>;
    }
    return (
      <Host>
        <div className="tm-adminm">
          <Page title="Admin" backLabel="Tasks" onBack={onBack}>
            <Group>
              {ADMIN_SECTIONS.map((s) => <Row key={s.id} icon={s.icon} label={s.label} onClick={() => { onSection(s.id); window.history.pushState({ adminSection: s.id }, ''); setPushed(true); }} />)}
            </Group>
          </Page>
        </div>
      </Host>
    );
  }
  return (
    <Host>
      <div className="tm-admin">
        <nav className="tm-side" aria-label="Admin" data-tour="admin-side">
          <button type="button" className="tm-mback" onClick={onBack}><Icon n="back" size={16} />Back to tasks</button>
          <div className="tm-sidelist">
            {ADMIN_SECTIONS.map((s) => <button key={s.id} type="button" title={s.label} data-tour={`admin-${s.id}`} className={section === s.id ? 'on' : ''} aria-current={section === s.id ? 'page' : undefined} onClick={() => onSection(s.id)}><Icon n={s.icon} /><span>{s.label}</span></button>)}
          </div>
        </nav>
        <div className="tm-content">{body()}</div>
      </div>
    </Host>
  );
}

// The org history feed: transitions, comments and the audit log. Others see only their projects' rows.
export function OrgHistoryPage() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void api.orgHistory().then(setItems, (e: Error) => setError(e.message)); }, []);
  return (
    <Host>
      <Page title="Organisation history" narrow>
        {error && <p className="error" role="alert">{error}</p>}
        {items?.length === 0 && <p className="tm-note">Nothing yet.</p>}
        {items?.map((i, n) => <Setting key={n} label={i.taskRef ?? 'Organisation'} help={`${new Date(i.at).toLocaleString()} · ${i.actor} · ${i.kind}`}><span className="tm-val">{i.text}</span></Setting>)}
      </Page>
    </Host>
  );
}
