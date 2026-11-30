// The read-only log wrapper for diagnosis runs (plan #510). The source of truth is scripts/diag-logs.sh; this copy is what the
// workflow writes into an app's run, where the repo has no scripts/ of its own. diagnosis.test.ts fails when they differ.
export const DIAG_LOGS_SCRIPT = `#!/usr/bin/env bash
# Read-only log wrapper for diagnosis tasks (plan #510). It can only READ: GitHub runs, Google Cloud logs and Cloud Run,
# Vercel deployment logs. There is no key file: GitHub uses the run's own token (GH_TOKEN), Google Cloud uses the
# already-signed-in gcloud (workload identity, read-only service account), Vercel uses a read-only token in
# VERCEL_READONLY_TOKEN. A source that is not set up says "NOT AVAILABLE: <why>" and exits 3, so the findings can
# list it under "Could not confirm". Every value is checked against a short allow-list pattern, nothing is run through a shell,
# and the output passes a redactor before it is printed.
#
#   diag-logs.sh github runs [--limit N]
#   diag-logs.sh github run <run-id> [--failed]
#   diag-logs.sh gcloud logs --project P [--service S] [--severity ERROR] [--since 2h] [--limit 100]
#   diag-logs.sh cloudrun logs --project P --service S [--region R] [--severity ERROR] [--since 2h] [--limit 100]
#   diag-logs.sh cloudrun status --project P --service S [--region R]
#   diag-logs.sh vercel deployments [--project NAME] [--limit N]
#   diag-logs.sh vercel logs --deployment <id-or-host> [--limit N]
set -euo pipefail

redact() {
  sed -E \\
    -e 's/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/[redacted key]/' \\
    -e 's/\\bgh[pousr]_[A-Za-z0-9]{20,}/[redacted]/g' \\
    -e 's/\\bgithub_pat_[A-Za-z0-9_]{20,}/[redacted]/g' \\
    -e 's/\\bvc[piarkt]_[A-Za-z0-9]{20,}/[redacted]/g' \\
    -e 's/\\bnapi_[A-Za-z0-9]{20,}/[redacted]/g' \\
    -e 's/\\bsk-[A-Za-z0-9_-]{16,}/[redacted]/g' \\
    -e 's/\\bAKIA[0-9A-Z]{16}\\b/[redacted]/g' \\
    -e 's/\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*/[redacted jwt]/g' \\
    -e 's/\\b(Bearer|Basic) +[A-Za-z0-9._~+\\/=-]{8,}/\\1 [redacted]/gI' \\
    -e 's/([A-Za-z0-9_.-]*(password|passwd|secret|token|api[_-]?key)[A-Za-z0-9_.-]*[=:] *)[^ ",;]+/\\1[redacted]/gI'
}
unavailable() { echo "NOT AVAILABLE: $1"; exit 3; }
die() { echo "diag-logs: $1" >&2; exit 2; }
need() { command -v "$1" >/dev/null 2>&1 || unavailable "$1 is not installed on this machine"; }
# Only plain words: letters, digits, dot, dash, underscore, colon (for a region or a project) and slash-free.
safe() { [[ "$2" =~ ^[A-Za-z0-9._:-]{1,100}$ ]] || die "$1 has characters that are not allowed"; }
num() { [[ "$2" =~ ^[0-9]{1,4}$ ]] || die "$1 must be a number"; }

SRC="\${1:-}"; CMD="\${2:-}"
[ -n "$SRC" ] && [ -n "$CMD" ] || die "usage: diag-logs.sh <github|gcloud|cloudrun|vercel> <command> [options]; see the top of this file"
shift 2

PROJECT=""; SERVICE=""; REGION=""; SEVERITY=""; SINCE="2h"; LIMIT="100"; DEPLOYMENT=""; FAILED=""; ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="\${2:-}"; shift 2;;
    --service) SERVICE="\${2:-}"; shift 2;;
    --region) REGION="\${2:-}"; shift 2;;
    --severity) SEVERITY="\${2:-}"; shift 2;;
    --since) SINCE="\${2:-}"; shift 2;;
    --limit) LIMIT="\${2:-}"; shift 2;;
    --deployment) DEPLOYMENT="\${2:-}"; shift 2;;
    --failed) FAILED=1; shift;;
    --*) die "unknown option $1";;
    *) ARG="$1"; shift;;
  esac
done
num limit "$LIMIT"
[ "$LIMIT" -le 1000 ] || LIMIT=1000
[ -z "$PROJECT" ] || safe project "$PROJECT"
[ -z "$SERVICE" ] || safe service "$SERVICE"
[ -z "$REGION" ] || safe region "$REGION"
[ -z "$DEPLOYMENT" ] || safe deployment "$DEPLOYMENT"
[ -z "$ARG" ] || safe argument "$ARG"
[[ "$SINCE" =~ ^[0-9]{1,3}[smhd]$ ]] || die "since is a number and s, m, h or d, like 2h"
if [ -n "$SEVERITY" ]; then
  case "$SEVERITY" in DEFAULT|DEBUG|INFO|NOTICE|WARNING|ERROR|CRITICAL|ALERT|EMERGENCY) ;; *) die "severity is one of DEFAULT DEBUG INFO NOTICE WARNING ERROR CRITICAL ALERT EMERGENCY";; esac
fi

gcloud_ready() {
  need gcloud
  [ -n "$PROJECT" ] || die "--project is required"
  gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | grep -q . \\
    || unavailable "gcloud is not signed in. Set up the read-only service account (logging.viewer, run.viewer) with workload identity, then repeat"
}

read_logs() { # $1 = filter built below from allow-listed values only
  gcloud logging read "$1" --project "$PROJECT" --freshness "$SINCE" --limit "$LIMIT" --order desc \\
    --format='value(timestamp,severity,resource.labels.service_name,textPayload,jsonPayload.message,httpRequest.status)' 2>&1
}

case "$SRC $CMD" in
  "github runs")
    need gh
    gh run list --limit "$LIMIT" --json databaseId,displayTitle,headBranch,event,status,conclusion,createdAt,url 2>&1 | redact;;
  "github run")
    need gh
    [ -n "$ARG" ] || die "give the run id"
    num run "$ARG"
    if [ -n "$FAILED" ]; then gh run view "$ARG" --log-failed 2>&1 | tail -n 400 | redact
    else gh run view "$ARG" 2>&1 | redact; fi;;
  "gcloud logs")
    gcloud_ready
    F='severity>=DEFAULT'
    [ -z "$SEVERITY" ] || F="severity>=$SEVERITY"
    [ -z "$SERVICE" ] || F="$F AND resource.labels.service_name=\\"$SERVICE\\""
    read_logs "$F" | redact;;
  "cloudrun logs")
    gcloud_ready
    [ -n "$SERVICE" ] || die "--service is required"
    F="resource.type=\\"cloud_run_revision\\" AND resource.labels.service_name=\\"$SERVICE\\""
    [ -z "$SEVERITY" ] || F="$F AND severity>=$SEVERITY"
    read_logs "$F" | redact;;
  "cloudrun status")
    gcloud_ready
    [ -n "$SERVICE" ] || die "--service is required"
    [ -n "$REGION" ] || die "--region is required"
    gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" \\
      --format='yaml(metadata.name,status.conditions,status.latestReadyRevisionName,status.traffic,status.url)' 2>&1 | redact;;
  "vercel deployments")
    need curl; need jq
    [ -n "\${VERCEL_READONLY_TOKEN:-}" ] || unavailable "VERCEL_READONLY_TOKEN is not set, so Vercel logs cannot be read. Add a read-only Vercel token as that secret"
    Q="limit=$LIMIT"; [ -z "$PROJECT" ] || Q="$Q&projectId=$PROJECT"
    curl -fsS --max-time 30 -X GET -H "Authorization: Bearer $VERCEL_READONLY_TOKEN" "https://api.vercel.com/v6/deployments?$Q" 2>&1 \\
      | jq -r '.deployments[]? | [.uid, .url, .state, (.created/1000|todate), (.meta.githubCommitRef // "")] | @tsv' | redact;;
  "vercel logs")
    need curl; need jq
    [ -n "\${VERCEL_READONLY_TOKEN:-}" ] || unavailable "VERCEL_READONLY_TOKEN is not set, so Vercel logs cannot be read. Add a read-only Vercel token as that secret"
    [ -n "$DEPLOYMENT" ] || die "--deployment is required (id or host name)"
    curl -fsS --max-time 30 -X GET -H "Authorization: Bearer $VERCEL_READONLY_TOKEN" "https://api.vercel.com/v3/deployments/$DEPLOYMENT/events?limit=$LIMIT&direction=backward" 2>&1 \\
      | jq -r '.[]? | [((.created // 0)/1000|todate), (.type // ""), (.payload.text // .text // "")] | @tsv' | redact;;
  *) die "unknown command: $SRC $CMD";;
esac
`;
