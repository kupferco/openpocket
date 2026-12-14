#!/usr/bin/env bash
# Deploys OpenPocket to Cloud Run from source. Run from the repo root:
#
#   npm run deploy:init      # fresh GCP project: APIs + permissions
#   npm run deploy:secrets   # first time, or to change a secret
#   npm run deploy:envs      # once: secrets for the staging and viber-staging copies
#   npm run deploy:ci-setup  # once: lets GitHub Actions deploy (no keys stored), cost guards
#                            # (deploy:ci is the same)
#   npm run deploy:domain    # once: map APP_DOMAIN (app.openpocket.cloud) to the service, prints the DNS record
#   npm run deploy           # by hand, emergencies only
#
# Normally GitHub deploys, from .github/workflows/deploy.yml:
#   main → production, staging → staging, any other branch → viber-staging,
#   wip/* and drafts/* branches → nowhere, an OpenPocket pull request → its own preview
#   (OPENPOCKET_ENV=preview PREVIEW_ID=<task number>: service viber-preview-<n>).
#
# OPENPOCKET_ENV picks the environment (default production). Project, region, repo and
# the name prefix come from the environment, else openpocket.config.json (written
# by `npm run setup`): GCP_PROJECT, GCP_REGION, GITHUB_REPO, SERVICE_PREFIX.
#
# Works from Cloud Shell on a phone: shell.cloud.google.com, clone, run.
set -euo pipefail

# Non-secret settings: env first, then openpocket.config.json.
CONFIG_FILE="${OPENPOCKET_CONFIG:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/openpocket.config.json}"
cfg() { [[ -f "$CONFIG_FILE" ]] && command -v jq >/dev/null 2>&1 && jq -r --arg k "$1" '.[$k] // empty' "$CONFIG_FILE" || true; }
PROJECT="${GCP_PROJECT:-$(cfg gcpProject)}"
REGION="${GCP_REGION:-$(cfg region)}"
REPO="${GITHUB_REPO:-${GITHUB_REPOSITORY:-$(cfg repo)}}"
P="${SERVICE_PREFIX:-$(cfg servicePrefix)}"; P="${P:-viber}"
[[ -n "$PROJECT" ]] || { echo "GCP_PROJECT is not set. Run 'npm run setup', or set it in the environment." >&2; exit 1; }
[[ -n "$REGION" ]] || { echo "GCP_REGION is not set. Run 'npm run setup', or set it in the environment." >&2; exit 1; }
[[ "${1:-}" != ci && "${1:-}" != ci-setup ]] || [[ -n "$REPO" ]] || { echo "GITHUB_REPO (owner/name) is not set. Run 'npm run setup'." >&2; exit 1; }
OPENPOCKET_ENV="${OPENPOCKET_ENV:-${VIBER_ENV:-production}}"  # the old name, still read
# SUFFIX names this environment's secrets. The service for viber-staging is
# viber-preview, because "viber-viber-staging" reads badly.
case "$OPENPOCKET_ENV" in
  production)    SUFFIX="";               NAME="$P" ;;
  staging)       SUFFIX="-staging";       NAME="$P-staging" ;;
  viber-staging) SUFFIX="-viber-staging"; NAME="$P-preview" ;;
  # A preview per OpenPocket task: viber-preview-<task number>. Its database is made
  # by the service itself, next to viber-staging's, and holds fake sample data.
  preview)
    : "${PREVIEW_ID:?PREVIEW_ID (the OpenPocket task number) is required for OPENPOCKET_ENV=preview}"
    SUFFIX="-viber-staging"; NAME="$P-preview-$PREVIEW_ID" ;;
  *) echo "OPENPOCKET_ENV must be production, staging, viber-staging or preview" >&2; exit 1 ;;
esac
SERVICE="${SERVICE:-$NAME}"

secret() { gcloud secrets describe "$1" --project "$PROJECT" >/dev/null 2>&1; }

put() {
  local name="$1" value="$2"
  if secret "$name"; then
    printf '%s' "$value" | gcloud secrets versions add "$name" --project "$PROJECT" --data-file=- >/dev/null
  else
    printf '%s' "$value" | gcloud secrets create "$name" --project "$PROJECT" --replication-policy=automatic --data-file=- >/dev/null
  fi
  echo "  set $name"
}

if [[ "${1:-}" == "domain" ]]; then
  # One instance on its own address (docs/hosted-deployment.md): a Cloud Run domain mapping, DNS only, no load balancer.
  # Safe to run again. The domain must be verified for the Google account first (Search Console); the script says so when it is not.
  DOMAIN="${APP_DOMAIN:?APP_DOMAIN is not set, e.g. APP_DOMAIN=app.openpocket.cloud}"
  if ! gcloud beta run domain-mappings describe --domain "$DOMAIN" --project "$PROJECT" --region "$REGION" >/dev/null 2>&1; then
    gcloud beta run domain-mappings create --service "$SERVICE" --domain "$DOMAIN" --project "$PROJECT" --region "$REGION" ||
      { echo "Mapping failed. Verify the domain first (Search Console, same Google account), or the region has no domain mappings: see docs/hosted-deployment.md." >&2; exit 1; }
  fi
  echo "DNS record to add in Cloudflare, proxy status DNS only (grey cloud) so Google can issue the certificate:"
  gcloud beta run domain-mappings describe --domain "$DOMAIN" --project "$PROJECT" --region "$REGION" \
    --format='table(status.resourceRecords.name, status.resourceRecords.type, status.resourceRecords.rrdata)'
  echo "Certificate status (wait for CertificateProvisioned: True):"
  gcloud beta run domain-mappings describe --domain "$DOMAIN" --project "$PROJECT" --region "$REGION" \
    --format='value(status.conditions.type, status.conditions.status)'
  exit 0
fi

if [[ "${1:-}" == "init" ]]; then
  # A fresh project: switch on what Cloud Run from source needs, and let the
  # default compute account (which both builds and runs OpenPocket) read secrets
  # and build. New projects no longer get these grants automatically.
  echo "Enabling APIs in $PROJECT (a minute or two)…"
  gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
    secretmanager.googleapis.com --project "$PROJECT"
  NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  SA="$NUMBER-compute@developer.gserviceaccount.com"
  for role in roles/secretmanager.secretAccessor roles/cloudbuild.builds.builder roles/run.builder; do
    gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role "$role" \
      --condition=None >/dev/null
    echo "  granted $role"
  done
  echo "Done. Next: bash scripts/deploy.sh secrets"
  exit 0
fi

# Asks for one pasted secret. Enter keeps the current value, if there is one.
ask() {
  local name="$1" label="$2" visible="${3:-}" v
  local hint=""
  if secret "$name"; then hint=" (Enter to keep current)"; fi
  if [[ -n "$visible" ]]; then read -rp "$label$hint: " v; else read -rsp "$label$hint: " v; echo; fi
  # Terminals wrap long tokens; a copied one can carry spaces or breaks.
  # None of these values legitimately contain whitespace, except the password.
  if [[ "$name" != $P-admin-password ]]; then v="$(printf '%s' "$v" | tr -d '[:space:]')"; fi
  if [[ -n "$v" ]]; then put "$name" "$v"; fi
}

if [[ "${1:-}" == "envs" ]]; then
  # The test copies get their own database (a database next to prod's in the
  # same Neon project) and their own random secrets. They share the GitHub
  # and Claude tokens and the admin password, but only read from GitHub.
  PROD_DB="$(gcloud secrets versions access latest --secret $P-database-url --project "$PROJECT")"
  for env in staging viber-staging; do
    sfx="-$env"; db="openpocket_${env//-/_}"
    secret "$P-database-url$sfx" || put "$P-database-url$sfx" "$(printf '%s' "$PROD_DB" | sed -E "s#/[^/?]+\?#/$db?#")"
    secret "$P-encryption-key$sfx" || put "$P-encryption-key$sfx" "$(openssl rand -base64 32)"
    secret "$P-mcp-secret$sfx"     || put "$P-mcp-secret$sfx" "$(openssl rand -hex 24)"
    secret "$P-hook-secret$sfx"    || put "$P-hook-secret$sfx" "$(openssl rand -hex 24)"
  done
  # The one-tap test login on OpenPocket's own previews. Only the preview deploy
  # below ever mounts it.
  secret $P-preview-test-password || put $P-preview-test-password "$(openssl rand -hex 16)"
  echo "Done. The databases viber_staging and viber_viber_staging must exist in the Neon project."
  exit 0
fi

if [[ "${1:-}" == "ci" || "${1:-}" == "ci-setup" ]]; then
  # One-time setup so GitHub Actions can deploy with NO stored key: it signs
  # in to Google with a short-lived token (workload identity federation) that
  # only workflows of $REPO can get. Safe to rerun. Needs gcloud (project
  # owner) and gh (repo admin), signed in.
  NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  SA="$P-deployer@$PROJECT.iam.gserviceaccount.com"
  COMPUTE="$NUMBER-compute@developer.gserviceaccount.com"
  AR_REPO="cloud-run-source-deploy"
  BUCKET="run-sources-$PROJECT-$REGION"
  gcloud services enable iamcredentials.googleapis.com sts.googleapis.com run.googleapis.com cloudbuild.googleapis.com \
    artifactregistry.googleapis.com --project "$PROJECT"

  echo "Workload identity pool and provider (only $REPO may use it)…"
  gcloud iam workload-identity-pools describe github --location global --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud iam workload-identity-pools create github --location global --project "$PROJECT" --display-name "GitHub Actions"
  gcloud iam workload-identity-pools providers describe github --workload-identity-pool github --location global \
    --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud iam workload-identity-pools providers create-oidc github --workload-identity-pool github --location global \
      --project "$PROJECT" --issuer-uri https://token.actions.githubusercontent.com \
      --attribute-mapping 'google.subject=assertion.sub,attribute.repository=assertion.repository' \
      --attribute-condition "assertion.repository == '$REPO'"

  echo "Deploy service account, with only what a source deploy needs…"
  gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud iam service-accounts create $P-deployer --project "$PROJECT" --display-name "Deploys OpenPocket from GitHub"
  # Project level: deploy Cloud Run services, start builds, read secret
  # metadata (checked by --set-secrets), read build logs, use the APIs.
  # No storage.admin and no artifactregistry.admin: those are bound below,
  # on the one bucket and the one repository.
  for role in roles/run.admin roles/cloudbuild.builds.editor roles/secretmanager.viewer \
    roles/serviceusage.serviceUsageConsumer roles/logging.viewer; do
    gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role "$role" --condition=None >/dev/null
    echo "  granted $role"
  done
  # Cloud Run runs OpenPocket as the default compute account; deploying as it needs this.
  gcloud iam service-accounts add-iam-policy-binding "$COMPUTE" \
    --project "$PROJECT" --member "serviceAccount:$SA" --role roles/iam.serviceAccountUser >/dev/null
  gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$PROJECT" --role roles/iam.workloadIdentityUser \
    --member "principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO" >/dev/null

  echo "Source bucket and image repository (so the grants above can be narrow)…"
  gcloud storage buckets describe "gs://$BUCKET" --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud storage buckets create "gs://$BUCKET" --project "$PROJECT" --location "$REGION" --uniform-bucket-level-access
  gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member "serviceAccount:$SA" \
    --role roles/storage.objectAdmin >/dev/null
  # Sketch files (PNG/GLB): the app deletes them with their sketch; the lifecycle rule is the backstop (31 days).
  SKETCH_BUCKET="${P}-sketches-$PROJECT"
  gcloud storage buckets describe "gs://$SKETCH_BUCKET" --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud storage buckets create "gs://$SKETCH_BUCKET" --project "$PROJECT" --location "$REGION" --uniform-bucket-level-access
  LIFECYCLE="$(mktemp)"
  echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":31}}]}' > "$LIFECYCLE"
  gcloud storage buckets update "gs://$SKETCH_BUCKET" --lifecycle-file "$LIFECYCLE" >/dev/null
  rm -f "$LIFECYCLE"
  gcloud storage buckets add-iam-policy-binding "gs://$SKETCH_BUCKET" --member "serviceAccount:$COMPUTE" \
    --role roles/storage.objectAdmin >/dev/null
  echo "Screenshot bucket: review images only, deleted after 30 days, never in git…"
  SHOTS="openpocket-shots-$PROJECT-$REGION"
  gcloud storage buckets describe "gs://$SHOTS" --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud storage buckets create "gs://$SHOTS" --project "$PROJECT" --location "$REGION" --uniform-bucket-level-access
  LIFE="$(mktemp)"
  echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' > "$LIFE"
  gcloud storage buckets update "gs://$SHOTS" --project "$PROJECT" --lifecycle-file "$LIFE"
  rm -f "$LIFE"
  gcloud storage buckets add-iam-policy-binding "gs://$SHOTS" --member "serviceAccount:$COMPUTE" \
    --role roles/storage.objectAdmin >/dev/null
  gcloud artifacts repositories describe "$AR_REPO" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud artifacts repositories create "$AR_REPO" --repository-format docker --location "$REGION" --project "$PROJECT" \
      --description "Cloud Run source deploys"
  gcloud artifacts repositories add-iam-policy-binding "$AR_REPO" --location "$REGION" --project "$PROJECT" \
    --member "serviceAccount:$SA" --role roles/artifactregistry.writer >/dev/null

  echo "Cost guard: keep only the last 5 images of each service…"
  POLICY="$(mktemp)"
  cat > "$POLICY" <<'JSON'
[
  { "name": "keep-last-5", "action": { "type": "Keep" }, "mostRecentVersions": { "keepCount": 5 } },
  { "name": "delete-the-rest", "action": { "type": "Delete" }, "condition": { "tagState": "any" } }
]
JSON
  gcloud artifacts repositories set-cleanup-policies "$AR_REPO" --location "$REGION" --project "$PROJECT" \
    --policy "$POLICY" --no-dry-run
  rm -f "$POLICY"

  # Per-task previews are dropped from the pipeline: it reads the viber-staging
  # database URL (the way into that server) to drop viber_preview_<n>.
  gcloud secrets describe $P-database-url-viber-staging --project "$PROJECT" >/dev/null 2>&1 &&
    gcloud secrets add-iam-policy-binding $P-database-url-viber-staging --project "$PROJECT" \
      --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor >/dev/null &&
    echo "  deployer may read $P-database-url-viber-staging (to drop preview databases)"

  echo "GitHub environments…"
  OWNER_ID="$(gh api user --jq .id)"
  for env in viber-staging staging; do
    if gh api -X PUT "repos/$REPO/environments/$env" >/dev/null 2>&1; then echo "  environment $env"
    else echo "  skipped environment $env (needs repo admin; GitHub creates it on first deploy)"; fi
  done
  # production waits for a reviewer: whoever runs this. Every prod deploy
  # (main) stops there until approved in the GitHub app.
  if echo "{\"reviewers\":[{\"type\":\"User\",\"id\":$OWNER_ID}]}" |
    gh api -X PUT "repos/$REPO/environments/production" --input - >/dev/null 2>&1; then
    echo "  environment production, with you as required reviewer"
  else
    echo "  COULD NOT create environment production with a reviewer. Do it by hand:"
    echo "  github.com/$REPO/settings/environments → New environment → production → Required reviewers → you"
  fi

  PROVIDER="projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/github"
  gh variable set GCP_WIF_PROVIDER -R "$REPO" --body "$PROVIDER"
  gh variable set GCP_DEPLOY_SA -R "$REPO" --body "$SA"
  echo
  echo "Done. Repository variables set on $REPO:"
  echo "  GCP_WIF_PROVIDER = $PROVIDER"
  echo "  GCP_DEPLOY_SA    = $SA"
  echo "Still by hand: branch protection on main requiring the check 'check' (README → Deploying OpenPocket)."
  exit 0
fi

if [[ "${1:-}" == "secrets" ]]; then
  echo "OpenPocket's secrets in $PROJECT. Random ones are generated; you paste the rest."
  secret $P-encryption-key || put $P-encryption-key "$(openssl rand -base64 32)"
  secret $P-mcp-secret     || put $P-mcp-secret "$(openssl rand -hex 24)"
  secret $P-hook-secret    || put $P-hook-secret "$(openssl rand -hex 24)"
  # The phone-push channel. Unguessable, because anyone who knows it can read it.
  secret $P-ntfy-topic     || put $P-ntfy-topic "$P-$(openssl rand -hex 12)"
  ask $P-database-url      "Neon connection string for OpenPocket" visible
  ask $P-admin-password    "Admin password for the web app"
  ask $P-github-token      "GitHub fine-grained token"
  ask $P-claude-oauth-token "Claude token (run: claude setup-token)"
  ask $P-resend-api-key    "Resend API key (optional)"
  ask $P-notify-email      "Email address for notifications (optional)" visible
  ask $P-notify-from       "From address for notification emails, e.g. OpenPocket <noreply@your-domain> (optional)" visible
  echo
  echo "Done. Next: npm run deploy"
  exit 0
fi

SECRETS="DATABASE_URL=$P-database-url$SUFFIX:latest"
SECRETS+=",ENCRYPTION_KEY=$P-encryption-key$SUFFIX:latest"
SECRETS+=",ADMIN_PASSWORD=$P-admin-password:latest"
SECRETS+=",MCP_SECRET=$P-mcp-secret$SUFFIX:latest"
SECRETS+=",HOOK_SECRET=$P-hook-secret$SUFFIX:latest"
SECRETS+=",GITHUB_TOKEN=$P-github-token:latest"
# Hosted (OPENPOCKET_MODE=multi, docs/hosted-deployment.md): no subscription token, no personal ntfy topic; users bring their own keys.
if [[ "${OPENPOCKET_MODE:-single}" != multi ]]; then SECRETS+=",CLAUDE_OAUTH_TOKEN=$P-claude-oauth-token:latest"; fi
if [[ "$OPENPOCKET_ENV" == production ]] && secret $P-github-webhook-secret; then SECRETS+=",GITHUB_WEBHOOK_SECRET=$P-github-webhook-secret:latest"; fi
# The GitHub App (sign-in with GitHub, docs/github-app.md): production only, and only
# when its secrets exist, so other deployments deploy as before without them.
if [[ "$OPENPOCKET_ENV" == production ]]; then
  for s in id slug client-id client-secret private-key; do
    var="GITHUB_APP_$(printf '%s' "$s" | tr 'a-z-' 'A-Z_')"
    if secret "$P-github-app-$s"; then SECRETS+=",$var=$P-github-app-$s:latest"; fi
  done
fi
# Only production sends notifications; the test copies stay quiet.
# Multi mode must not mount CLAUDE_OAUTH_TOKEN, NTFY_TOPIC or NOTIFY_EMAIL: apps/api/src/modeguard.ts SINGLE_ONLY refuses to boot with
# any of them. Keep the three multi-mode checks in this file in step with that list (NOTIFY_FROM is allowed).
if [[ "$OPENPOCKET_ENV" == production ]]; then
  if [[ "${OPENPOCKET_MODE:-single}" != multi ]] && secret $P-ntfy-topic; then SECRETS+=",NTFY_TOPIC=$P-ntfy-topic:latest"; fi
  if secret $P-resend-api-key; then SECRETS+=",RESEND_API_KEY=$P-resend-api-key:latest"; fi
  # No personal addresses live in the code: they come from these secrets.
  # Without them (and without NOTIFY_EMAIL / NOTIFY_FROM in the environment) email is skipped.
  if [[ "${OPENPOCKET_MODE:-single}" != multi ]] && secret $P-notify-email; then SECRETS+=",NOTIFY_EMAIL=$P-notify-email:latest"; fi
  if secret $P-notify-from; then SECRETS+=",NOTIFY_FROM=$P-notify-from:latest"; fi
fi

# Preview host (Cloudflare Tunnel, docs/machines.md): production only. The API token comes from
# Secret Manager; without it nothing is passed and the server keeps temporary tunnel addresses.
if [[ "$OPENPOCKET_ENV" == production ]]; then
  if secret $P-cloudflare-api-token; then SECRETS+=",CLOUDFLARE_API_TOKEN=$P-cloudflare-api-token:latest"; fi
fi

# The one-tap test login exists on per-task previews only (fake data). No
# other environment mounts this secret, and the server ignores it elsewhere.
# The deployer can only read secret metadata, not create secrets, so a missing
# one is not an error: the server derives the password instead.
if [[ "$OPENPOCKET_ENV" == preview ]]; then
  if secret $P-preview-test-password; then
    SECRETS+=",PREVIEW_TEST_PASSWORD=$P-preview-test-password:latest"
  else
    # Not fatal: the server derives the test password from ENCRYPTION_KEY.
    echo "::notice::Secret $P-preview-test-password is not set up, so this preview uses a password derived from its encryption key. Nothing to do."
  fi
fi

# PUBLIC_URL needs the service URL, which only exists after the first deploy.
URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format='value(status.url)' 2>/dev/null || true)"

ENVS="OPENPOCKET_ENV=$OPENPOCKET_ENV"
if [[ -n "$REPO" ]]; then ENVS+=",OPENPOCKET_REPO=$REPO"; fi
# Plain env values, only when no secret supplies them (see above).
if [[ "$OPENPOCKET_ENV" == production ]]; then
  ENVS+=",SKETCH_BUCKET=${P}-sketches-$PROJECT" # created by deploy:ci-setup
  if [[ "${OPENPOCKET_MODE:-single}" != multi ]] && [[ -n "${NOTIFY_EMAIL:-}" ]] && ! secret $P-notify-email; then ENVS+=",NOTIFY_EMAIL=$NOTIFY_EMAIL"; fi
  if [[ -n "${NOTIFY_FROM:-}" ]] && ! secret $P-notify-from; then ENVS+=",NOTIFY_FROM=$NOTIFY_FROM"; fi
  # Legal pages (/terms, /privacy), both modes. --set-env-vars replaces everything, so they must be passed on every deploy.
  if [[ -n "${CONTACT_EMAIL:-}" ]]; then ENVS+=",CONTACT_EMAIL=$CONTACT_EMAIL"; fi
  if [[ -n "${LEGAL_UPDATED:-}" ]]; then ENVS+=",LEGAL_UPDATED=$LEGAL_UPDATED"; fi
fi
# Cloudflare values are plain (not secret). All three or none: a partial set would show links that do not open.
# --set-env-vars replaces every setting each deploy, so they must be listed here to survive.
if [[ "$OPENPOCKET_ENV" == production ]] && secret $P-cloudflare-api-token \
   && [[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" && -n "${CLOUDFLARE_ZONE_ID:-}" ]]; then
  ENVS+=",TUNNEL_DOMAIN=${TUNNEL_DOMAIN:-openpocket.cloud},CLOUDFLARE_ACCOUNT_ID=$CLOUDFLARE_ACCOUNT_ID,CLOUDFLARE_ZONE_ID=$CLOUDFLARE_ZONE_ID"
elif [[ "$OPENPOCKET_ENV" == production ]]; then
  echo "::notice::Preview host not configured: needs secret $P-cloudflare-api-token and repository variables CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_ZONE_ID (docs/machines.md)."
fi
SCALE=(--max-instances 2)
LABELS=()
if [[ "$OPENPOCKET_ENV" == preview ]]; then
  ENVS+=",PREVIEW_ID=$PREVIEW_ID,SEED_REV=${SEED_REV:-${GITHUB_SHA:-dev}}"
  SCALE=(--max-instances 1)
  # Labels: lowercase letters, digits, - and _ only, at most 63 characters.
  BRANCH_LABEL="$(printf '%s' "${PREVIEW_BRANCH:-unknown}" | tr 'A-Z/.' 'a-z--' | tr -c 'a-z0-9_\n-' '-' | cut -c1-63)"
  LABELS=(--labels "viber-preview=true,viber-task=$PREVIEW_ID,viber-branch=$BRANCH_LABEL")
fi
# One instance on its own address (docs/hosted-deployment.md): PUBLIC_URL is the custom domain (https://app.openpocket.cloud), not
# the Cloud Run one, in every mode. Production in multi mode refuses to deploy without it, so a switch can never fall back to the
# run.app address by accident. Also the mode, the starter repo, the landing page and the one owner who claims user 1.
if [[ -n "${PUBLIC_URL:-}" ]]; then URL="${PUBLIC_URL%/}"; fi
# A preview's PUBLIC_URL is the fixed address (t<n>--<code>.<domain>, OP #799), passed by the workflow as PREVIEW_PUBLIC_URL, so the service builds its
# absolute links from it. $URL stays the service's own run.app address: the route table points at it and the workflow's checks and report use it.
SERVICE_PUBLIC_URL=""
if [[ "$OPENPOCKET_ENV" == preview && -n "${PREVIEW_PUBLIC_URL:-}" ]]; then SERVICE_PUBLIC_URL="${PREVIEW_PUBLIC_URL%/}"; fi
if [[ "${OPENPOCKET_MODE:-single}" == multi ]]; then
  if [[ "$OPENPOCKET_ENV" == production && -z "${PUBLIC_URL:-}" ]]; then echo "PUBLIC_URL is not set (e.g. https://app.openpocket.cloud). Multi mode needs the real address." >&2; exit 1; fi
  ENVS+=",OPENPOCKET_MODE=multi"
  if [[ -n "${STARTER_TEMPLATE:-}" ]]; then ENVS+=",STARTER_TEMPLATE=$STARTER_TEMPLATE"; fi
  if [[ -n "${LANDING_URL:-}" ]]; then ENVS+=",LANDING_URL=$LANDING_URL"; fi
  if [[ -n "${OWNER_GITHUB_LOGIN:-}" ]]; then ENVS+=",OWNER_GITHUB_LOGIN=$OWNER_GITHUB_LOGIN"; fi
  if [[ -n "${OWNER_GITHUB_ID:-}" ]]; then ENVS+=",OWNER_GITHUB_ID=$OWNER_GITHUB_ID"; fi
fi

if [[ -n "$SERVICE_PUBLIC_URL" ]]; then ENVS+=",PUBLIC_URL=$SERVICE_PUBLIC_URL"; elif [[ -n "$URL" ]]; then ENVS+=",PUBLIC_URL=$URL"; fi

# Timing: where a deploy spends its time shows in the job log (the "Deploy" step).
T0=$SECONDS
# IMAGE is set by the workflow when it built the image with cached layers; otherwise Cloud Build builds it.
if [[ -n "${IMAGE:-}" ]]; then SOURCE=(--image "$IMAGE"); else SOURCE=(--source .); fi
gcloud run deploy "$SERVICE" \
  --project "$PROJECT" \
  --region "$REGION" \
  "${SOURCE[@]}" \
  --allow-unauthenticated \
  --min-instances 0 \
  "${SCALE[@]}" \
  ${LABELS[@]+"${LABELS[@]}"} \
  --memory 512Mi \
  --set-secrets "$SECRETS" \
  --set-env-vars "$ENVS" \
  --quiet

echo "::notice::Timing: gcloud run deploy took $((SECONDS - T0))s ($([[ -n "${IMAGE:-}" ]] && echo 'prebuilt cached image' || echo 'built from source on Cloud Build'))"
if [[ -z "$URL" ]]; then
  URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format='value(status.url)')"
  gcloud run services update "$SERVICE" --project "$PROJECT" --region "$REGION" --update-env-vars "PUBLIC_URL=${SERVICE_PUBLIC_URL:-$URL}" >/dev/null
fi
echo
echo "OpenPocket ($OPENPOCKET_ENV) is at $URL"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "url=$URL" >> "$GITHUB_OUTPUT"; fi
