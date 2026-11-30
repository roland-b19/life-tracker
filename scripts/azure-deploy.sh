#!/usr/bin/env bash
set -euo pipefail

environment="${1:-}"
location="${2:-polandcentral}"
image_digest="${3:-}"

if [[ ! "$environment" =~ ^[a-z0-9-]{1,12}$ || ! "$location" =~ ^[a-z0-9-]+$ || ! "$image_digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "Usage: $0 <environment> <location> <image-digest (sha256:<64 lowercase hex characters>)>" >&2
  exit 1
fi

if [[ "${DEPLOY_APPROVED:-}" != "YES" || "${COST_GATE_APPROVED:-}" != "YES" ]]; then
  echo "Refusing deployment. Set DEPLOY_APPROVED=YES and COST_GATE_APPROVED=YES after explicit approval." >&2
  exit 1
fi

for command_name in az docker; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

az bicep build --file infra/main.bicep --stdout >/dev/null
az account show --output none

for required_var in DB_ADMIN_PASSWORD DATABASE_URL NEXTAUTH_SECRET AUTH_AZURE_CLIENT_SECRET AUTH_AZURE_TENANT_ID AUTH_AZURE_CLIENT_ID AUTH_ISSUER NEXTAUTH_URL VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT; do
  if [[ -z "${!required_var:-}" ]]; then
    echo "Missing required deployment environment variable: $required_var" >&2
    exit 1
  fi
done

# The app and the worker read DATABASE_URL as given, while the migrate job derives the host from the env name (Bicep postgresName), so a mismatch only fails late.
expected_db_host="lifetracker${environment//-/}pg.postgres.database.azure.com"
db_host=$(printf '%s' "$DATABASE_URL" | sed -E 's#^[a-z]+://([^@/]*@)?([^:/?]+).*#\2#')
if [[ "$db_host" != "$expected_db_host" ]]; then
  echo "DATABASE_URL must point to the host $expected_db_host for environment $environment." >&2
  exit 1
fi

# The app refuses every sign-in without an owner allowlist (Entra object ids, comma-separated).
owner_allowlist="${OWNER_ALLOWLIST:-$(az ad signed-in-user show --query id -o tsv)}"
# The az default is the object id in the az login tenant: it only fits the app when that is the app's tenant, otherwise it would lock the owner out.
if [[ -z "${OWNER_ALLOWLIST:-}" && "$(az account show --query tenantId -o tsv)" != "$AUTH_AZURE_TENANT_ID" ]]; then
  echo "The az login tenant differs from AUTH_AZURE_TENANT_ID: export OWNER_ALLOWLIST with the owner's object id in the app's tenant." >&2
  exit 1
fi
guid_re='[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
if [[ ! "$owner_allowlist" =~ ^${guid_re}(,${guid_re})*$ ]]; then
  echo "OWNER_ALLOWLIST must be one or more comma-separated Entra object ids (GUIDs); got: '$owner_allowlist'" >&2
  exit 1
fi

db_admin_login="${DB_ADMIN_LOGIN:-ltadmin}"
postgres_sku="${POSTGRES_SKU:-Standard_B1ms}"
owner_email="${OWNER_EMAIL:-$(az account show --query user.name -o tsv)}"
resource_group="life-tracker-$environment"

loc_suffix=$(echo "$location" | cut -c1-2)
acr_name="lifetracker${environment}${loc_suffix}acr"
acr_login_server="${acr_name}.azurecr.io"
acr_image="$acr_login_server/life-tracker"
acr_worker_image="$acr_login_server/life-tracker-worker"
# What-if never pulls an image, and the worker image does not exist yet (ACR is created below): its digest is only known after the push.
placeholder_digest="sha256:$(printf '0%.0s' {1..64})"

echo "Ensuring resource group exists with required tags: $resource_group"
az group create \
  --name "$resource_group" \
  --location "$location" \
  --tags project=life-tracker env="$environment" owner="$owner_email" \
  --output none

# A rerun cannot change the Postgres major version (a major upgrade is not done by redeploying).
existing_pg_version=$(az postgres flexible-server show --name "lifetracker${environment//-/}pg" --resource-group "$resource_group" --query version -o tsv 2>/dev/null || true)
if [[ -n "$existing_pg_version" && "$existing_pg_version" != "17" ]]; then
  echo "The Postgres server of $environment runs version $existing_pg_version, not 17. Tear the environment down first: ./scripts/azure-teardown.sh $environment DELETE" >&2
  exit 1
fi

# A deleted vault holds its name for 90 days, so a first run gets a new suffixed name. A rerun reuses the vault the env's group already holds, so the private endpoint, DNS and role names stay the same.
kv_name=$(az keyvault list --resource-group "$resource_group" --query "[?starts_with(name, 'lt${environment}${loc_suffix}kv')].name | [0]" -o tsv)
if [[ -z "$kv_name" ]]; then
  run_suffix=$(date +%s | tail -c 5)
  kv_name="lt${environment}${loc_suffix}kv${run_suffix}"
fi

echo "Running what-if preview for $resource_group in $location..."
az deployment group what-if \
  --resource-group "$resource_group" \
  --template-file infra/main.bicep \
  --parameters \
    environment="$environment" \
    owner="$owner_email" \
    imageDigest="$image_digest" \
    dbAdminLogin="$db_admin_login" \
    dbAdminPassword="$DB_ADMIN_PASSWORD" \
    databaseUrl="$DATABASE_URL" \
    nextAuthSecret="$NEXTAUTH_SECRET" \
    authAzureClientSecret="$AUTH_AZURE_CLIENT_SECRET" \
    nextAuthUrl="$NEXTAUTH_URL" \
    authAzureTenantId="$AUTH_AZURE_TENANT_ID" \
    authAzureClientId="$AUTH_AZURE_CLIENT_ID" \
    authIssuer="$AUTH_ISSUER" \
    ownerAllowlist="$owner_allowlist" \
    postgresSku="$postgres_sku" \
    registryName="$acr_name" \
    keyVaultName="$kv_name" \
    workerImageDigest="$placeholder_digest" \
    vapidPublicKey="$VAPID_PUBLIC_KEY" \
    vapidSubject="$VAPID_SUBJECT" \
    vapidPrivateKey="$VAPID_PRIVATE_KEY"

if [[ "${CONFIRM_DEPLOY:-}" != "YES" ]]; then
  echo "What-if preview complete. Set CONFIRM_DEPLOY=YES to proceed with live deployment."
  exit 0
fi

# ── Step: Bootstrap ACR and push container image ─────────────────────────────
# shortcut: ACR is bootstrapped and public access used briefly for image push;
# Bicep will lock it down with private endpoint and publicNetworkAccess=Disabled.
echo "Ensuring ACR exists for container image push: $acr_name"
if ! az acr show --name "$acr_name" --resource-group "$resource_group" --output none 2>/dev/null; then
  az acr create \
    --name "$acr_name" \
    --resource-group "$resource_group" \
    --location "$location" \
    --sku Premium \
    --tags project=life-tracker env="$environment" owner="$owner_email" \
    --output none
else
  # A rerun after Bicep locked the registry (publicNetworkAccess Disabled): open it for the push only, as the first run has it. The registry has no networkRuleSet, so its default action stays Allow. Bicep locks it again below.
  az acr update \
    --name "$acr_name" \
    --resource-group "$resource_group" \
    --public-network-enabled true \
    --output none
fi

# Whatever happens next (failed push, failed Bicep, success), leave the registry locked again.
trap 'az acr update --name "$acr_name" --resource-group "$resource_group" --public-network-enabled false --output none || true' EXIT

echo "Authenticating to ACR: $acr_login_server"
auth_ok=false
for attempt in $(seq 1 6); do
  if token=$(az acr login --name "$acr_name" --expose-token --output tsv --query accessToken 2>/dev/null); then
    if echo "$token" | docker login "$acr_login_server" --username 00000000-0000-0000-0000-000000000000 --password-stdin >/dev/null 2>&1; then
      echo "Successfully authenticated to ACR via token."
      auth_ok=true
      break
    fi
  fi
  echo "Waiting for ACR endpoint DNS propagation (attempt $attempt/6)..."
  sleep 5
done

if [[ "$auth_ok" != "true" ]]; then
  echo "FATAL: Failed to authenticate to ACR $acr_name after 6 attempts." >&2
  exit 1
fi

echo "Tagging and pushing image $acr_image@$image_digest"
if docker image inspect "$image_digest" >/dev/null 2>&1; then
  docker tag "$image_digest" "$acr_image:deploy"
else
  # Azure turns the web push feature on: the public VAPID key is inlined into the page at build time (a local image passed by digest must be built the same way).
  docker build --platform linux/amd64 \
    --build-arg NEXT_PUBLIC_PUSH_ENABLED=true \
    --build-arg NEXT_PUBLIC_VAPID_PUBLIC_KEY="$VAPID_PUBLIC_KEY" \
    -t "$acr_image:deploy" .
fi
docker push "$acr_image:deploy"
pushed_digest=$(docker inspect --format='{{index .RepoDigests 0}}' "$acr_image:deploy" | cut -d@ -f2)
echo "Image pushed with digest: $pushed_digest"

# Verify digest matches the one passed to Bicep (immutable guarantee)
if [[ "$pushed_digest" != "$image_digest" ]]; then
  echo "FATAL: pushed digest ($pushed_digest) does not match expected ($image_digest)" >&2
  echo "Run: ./scripts/azure-teardown.sh $environment DELETE" >&2
  exit 1
fi

# The reminder worker is a separate image built from worker/ (its own dependencies); its digest comes from the push.
echo "Building and pushing the reminder worker image"
docker build --platform linux/amd64 -t "$acr_worker_image:deploy" worker
docker push "$acr_worker_image:deploy"
worker_image_digest=$(docker inspect --format='{{index .RepoDigests 0}}' "$acr_worker_image:deploy" | cut -d@ -f2)
if [[ ! "$worker_image_digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "FATAL: unexpected worker image digest: $worker_image_digest" >&2
  echo "Run: ./scripts/azure-teardown.sh $environment DELETE" >&2
  exit 1
fi
echo "Worker image pushed with digest: $worker_image_digest"

echo "Deploying infrastructure to $resource_group..."
# A fresh role assignment (AcrPull for the worker jobs) needs a minute to propagate; the deployment is idempotent, so one retry settles it.
deploy_infra() {
az deployment group create \
  --name main \
  --resource-group "$resource_group" \
  --template-file infra/main.bicep \
  --parameters \
    environment="$environment" \
    owner="$owner_email" \
    imageDigest="$image_digest" \
    dbAdminLogin="$db_admin_login" \
    dbAdminPassword="$DB_ADMIN_PASSWORD" \
    databaseUrl="$DATABASE_URL" \
    nextAuthSecret="$NEXTAUTH_SECRET" \
    authAzureClientSecret="$AUTH_AZURE_CLIENT_SECRET" \
    nextAuthUrl="$NEXTAUTH_URL" \
    authAzureTenantId="$AUTH_AZURE_TENANT_ID" \
    authAzureClientId="$AUTH_AZURE_CLIENT_ID" \
    authIssuer="$AUTH_ISSUER" \
    ownerAllowlist="$owner_allowlist" \
    postgresSku="$postgres_sku" \
    registryName="$acr_name" \
    keyVaultName="$kv_name" \
    workerImageDigest="$worker_image_digest" \
    vapidPublicKey="$VAPID_PUBLIC_KEY" \
    vapidSubject="$VAPID_SUBJECT" \
    vapidPrivateKey="$VAPID_PRIVATE_KEY" \
  --output none
}

deployed=false
for attempt in 1 2; do
  if deploy_infra; then
    deployed=true
    break
  fi
  if [[ "$attempt" == "1" ]]; then
    echo "First deployment attempt failed, retrying in 90 seconds (role assignments propagate slowly)..." >&2
    sleep 90
  fi
done
if [[ "$deployed" != "true" ]]; then
  echo "Deployment failed! Rerun the same command to resume, or run teardown to stop paying for what exists:" >&2
  echo "./scripts/azure-teardown.sh $environment DELETE" >&2
  exit 1
fi

echo "Deployment succeeded. Non-secret outputs:"
deployment_outputs=$(az deployment group show \
  --name main \
  --resource-group "$resource_group" \
  --query "{resourceGroup:properties.outputs.resourceGroupName.value, appUrl:properties.outputs.containerAppUrl.value, postgresServer:properties.outputs.postgresServerName.value, acrLoginServer:properties.outputs.acrLoginServer.value, queueAccount:properties.outputs.queueAccountName.value, workerJobs:properties.outputs.workerJobNames.value}" \
  -o json)
echo "$deployment_outputs"

app_url=$(echo "$deployment_outputs" | grep -o '"appUrl": *"[^"]*"' | cut -d'"' -f4)

# ── Step: Synchronize live FQDN into NEXTAUTH_URL ────────────────────────────
echo "Synchronizing NEXTAUTH_URL on container app to live FQDN: $app_url"
az containerapp update \
  --name "life-tracker-$environment-app" \
  --resource-group "$resource_group" \
  --set-env-vars NEXTAUTH_URL="$app_url" \
  --output none

# ── Step: Update Entra redirect URIs ────────────────────────────────────────
echo "Updating Entra app redirect URIs for: $app_url"
az ad app update \
  --id "$AUTH_AZURE_CLIENT_ID" \
  --web-redirect-uris "${app_url}/api/auth/callback/azure-ad" "http://localhost:3000/api/auth/callback/azure-ad" \
  --output none

# ── Step: Run database migrations (own script, so it can be rerun alone) ─────
./scripts/azure-migrate.sh "$environment" "$location" "$image_digest"

echo ""
echo "Deployment complete."
echo "  App URL:  $app_url"
echo "  ACR:      $acr_login_server"
echo ""
echo "Next steps:"
echo "  1. NEXTAUTH_URL on the app was synced to $app_url automatically (nothing to update in .env.azure)"
echo "  2. Run end-to-end smoke tests (health, Entra login, authorization)"
echo "  3. Check the reminder pipeline: add a task with a reminder a few minutes ahead, enable reminders in the app, then"
echo "     az containerapp job execution list --name life-tracker-$environment-enqueue --resource-group $resource_group -o table"
echo "     az containerapp job execution list --name life-tracker-$environment-send --resource-group $resource_group -o table"
echo "  4. Run teardown after validation: ./scripts/azure-teardown.sh $environment DELETE"
