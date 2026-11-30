// What a webhook delivery says, for the log (OP #612): event, action, repo, sha, run id, whatever the event normalises to.
// Pure. Every delivery is logged, including those that normalise to nothing, so a project with no events can be told from
// a project whose events were ignored.
type Payload = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface DeliveryFacts { event: string; action: string | null; repo: string | null; sha: string | null; runId: number | null }

const num = (x: unknown): number | null => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };
const str = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

export function deliveryFacts(event: string, p: Payload): DeliveryFacts {
  const repo = str(p?.repository?.full_name);
  const action = str(p?.action);
  let sha: string | null = null;
  let runId: number | null = null;
  switch (event) {
    case 'workflow_run': sha = str(p.workflow_run?.head_sha); runId = num(p.workflow_run?.id); break;
    case 'workflow_job': sha = str(p.workflow_job?.head_sha); runId = num(p.workflow_job?.run_id); break;
    case 'check_suite': sha = str(p.check_suite?.head_sha); break;
    case 'check_run': sha = str(p.check_run?.head_sha); break;
    case 'deployment_status': sha = str(p.deployment?.sha); break;
    case 'pull_request': sha = str(p.pull_request?.merge_commit_sha) ?? str(p.pull_request?.head?.sha); break;
    case 'push': sha = str(p.after); break;
    default: sha = str(p?.after) ?? str(p?.sha);
  }
  return { event, action, repo, sha, runId };
}
