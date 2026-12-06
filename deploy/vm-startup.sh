#!/bin/bash
# Runs as root on every boot of the VM: mounts the data disk, installs Docker,
# and starts the app with the env file fetched from Secret Manager.
set -euo pipefail
attr() { curl -fs -H Metadata-Flavor:Google "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }

DEV=/dev/disk/by-id/google-data
blkid "$DEV" >/dev/null || mkfs.ext4 -q -m 0 -F "$DEV"
mkdir -p /mnt/data
mountpoint -q /mnt/data || mount -o discard,defaults "$DEV" /mnt/data
grep -q ' /mnt/data ' /etc/fstab || echo "$DEV /mnt/data ext4 discard,defaults,nofail 0 2" >>/etc/fstab
chown 1000:1000 /mnt/data

command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
gcloud auth configure-docker "$(attr region)-docker.pkg.dev" --quiet >/dev/null 2>&1

install -d -m 700 /etc/mist-agents
umask 077
gcloud secrets versions access latest --secret "$(attr env-secret)" >/etc/mist-agents/app.env.new
mv /etc/mist-agents/app.env.new /etc/mist-agents/app.env

if [ -f /opt/mist-agents/compose.yaml ] && [ -f /opt/mist-agents/.env ]; then
  cd /opt/mist-agents && docker compose pull -q && docker compose up -d
fi
