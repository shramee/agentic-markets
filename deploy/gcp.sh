#!/usr/bin/env bash
# Deploys the console and API to one Compute Engine VM: Docker runs the app and
# Caddy (HTTPS for $DOMAIN), SQLite lives on a persistent disk, and the app's
# env file is a Secret Manager secret.
#
#   deploy/gcp.sh setup             APIs, registry, service account, IP, firewall, disk, VM
#   deploy/gcp.sh secret <env file> store the app's env file as a new secret version
#   deploy/gcp.sh image             pack the MIST SDK, build and push the image
#   deploy/gcp.sh deploy            copy compose + Caddyfile, refresh the env, pull, start
#   deploy/gcp.sh db <agents.db>    replace the app's database (stops and restarts the app)
#   deploy/gcp.sh ip | logs | ssh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${GCP_PROJECT:?set GCP_PROJECT}"
: "${DOMAIN:?set DOMAIN, e.g. agents.example.com}"
REGION=${GCP_REGION:-us-central1}
ZONE=${GCP_ZONE:-$REGION-a}
NAME=${DEPLOY_NAME:-mist-agents}
MACHINE=${MACHINE_TYPE:-e2-small}
DISK_GB=${DATA_DISK_GB:-20}
SDK_DIR=${MIST_SDK_DIR:-../../mist/sdk}
SECRET=$NAME-env
REPO=$REGION-docker.pkg.dev/$GCP_PROJECT/$NAME
SA=$NAME-vm@$GCP_PROJECT.iam.gserviceaccount.com
g() { gcloud --project "$GCP_PROJECT" --quiet "$@"; }
vm() { g compute ssh "$NAME" --zone "$ZONE" --command "$1"; }
image_tag() { echo "$REPO/web:$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- web || echo -dirty)"; }

case "${1:-}" in
setup)
  g services enable compute.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com
  g artifacts repositories describe "$NAME" --location "$REGION" >/dev/null 2>&1 ||
    g artifacts repositories create "$NAME" --location "$REGION" --repository-format docker
  g iam service-accounts describe "$SA" >/dev/null 2>&1 || g iam service-accounts create "$NAME-vm" --display-name "$NAME VM"
  g artifacts repositories add-iam-policy-binding "$NAME" --location "$REGION" --member "serviceAccount:$SA" --role roles/artifactregistry.reader >/dev/null
  g secrets describe "$SECRET" >/dev/null 2>&1 || g secrets create "$SECRET" --replication-policy automatic
  g secrets add-iam-policy-binding "$SECRET" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor >/dev/null
  g compute addresses describe "$NAME-ip" --region "$REGION" >/dev/null 2>&1 || g compute addresses create "$NAME-ip" --region "$REGION"
  g compute firewall-rules describe "$NAME-web" >/dev/null 2>&1 ||
    g compute firewall-rules create "$NAME-web" --allow tcp:80,tcp:443,udp:443 --target-tags "$NAME"
  g compute disks describe "$NAME-data" --zone "$ZONE" >/dev/null 2>&1 ||
    g compute disks create "$NAME-data" --zone "$ZONE" --size "${DISK_GB}GB" --type pd-balanced
  g compute instances describe "$NAME" --zone "$ZONE" >/dev/null 2>&1 ||
    g compute instances create "$NAME" --zone "$ZONE" --machine-type "$MACHINE" \
      --image-family debian-12 --image-project debian-cloud --boot-disk-size 20GB \
      --address "$NAME-ip" --tags "$NAME" --service-account "$SA" --scopes cloud-platform \
      --disk "name=$NAME-data,device-name=data,mode=rw,auto-delete=no" \
      --metadata "region=$REGION,env-secret=$SECRET" --metadata-from-file startup-script=deploy/vm-startup.sh
  echo "Point an A record for $DOMAIN at $("$0" ip)."
  ;;
ip) g compute addresses describe "$NAME-ip" --region "$REGION" --format 'value(address)' ;;
secret)
  [ -f "${2:-}" ] || { echo "usage: $0 secret <env file>" >&2; exit 1; }
  g secrets versions add "$SECRET" --data-file "$2" >/dev/null && echo "stored a new version of $SECRET"
  ;;
image)
  mkdir -p deploy/.build && rm -f deploy/.build/*.tgz
  (cd "$SDK_DIR" && npm pack --silent --pack-destination "$OLDPWD/deploy/.build" >/dev/null)
  mv deploy/.build/mistcash-sdk-*.tgz deploy/.build/mistcash-sdk.tgz
  docker buildx build --platform linux/amd64 -f deploy/Dockerfile -t "$(image_tag)" --push .
  image_tag >deploy/.build/image
  ;;
deploy)
  IMAGE=$(cat deploy/.build/image)
  g compute scp --zone "$ZONE" deploy/compose.yaml deploy/Caddyfile "$NAME:/tmp/"
  vm "sudo install -d /opt/mist-agents && sudo mv /tmp/compose.yaml /tmp/Caddyfile /opt/mist-agents/ &&
      printf 'IMAGE=%s\nDOMAIN=%s\n' '$IMAGE' '$DOMAIN' | sudo tee /opt/mist-agents/.env >/dev/null &&
      sudo google_metadata_script_runner startup"
  ;;
db)
  [ -f "${2:-}" ] || { echo "usage: $0 db <agents.db>" >&2; exit 1; }
  g compute scp --zone "$ZONE" "$2" "$NAME:/tmp/agents.db"
  vm "cd /opt/mist-agents && sudo docker compose stop app &&
      sudo rm -f /mnt/data/agents.db-wal /mnt/data/agents.db-shm &&
      sudo install -o 1000 -g 1000 -m 600 /tmp/agents.db /mnt/data/agents.db && rm /tmp/agents.db &&
      sudo docker compose start app"
  ;;
logs) vm "cd /opt/mist-agents && sudo docker compose logs --tail ${2:-100}" ;;
ssh) g compute ssh "$NAME" --zone "$ZONE" ;;
*) sed -n '2,13p' "$0"; exit 1 ;;
esac
