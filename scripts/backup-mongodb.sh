#!/usr/bin/env bash
# Saves a compressed copy of the DeployDock database from the running Compose
# stack and deletes the oldest copies.
#
# Usage: scripts/backup-mongodb.sh [directory] [copies to keep]
# Restore: see "Back Up and Restore" in README.md.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
directory="${1:-backups}"
keep="${2:-14}"
if ! [[ "$keep" =~ ^[1-9][0-9]*$ ]]; then
  echo "Copies to keep must be a positive number." >&2
  exit 1
fi

umask 077
mkdir -p "$directory"
name="deploydock-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
partial="$directory/.$name.partial"
trap 'rm -f "$partial"' EXIT

# The password is read inside the container and never reaches the host's shell.
docker compose exec -T mongodb sh -c 'exec mongodump --quiet --username admin --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db deploydock --archive --gzip' > "$partial"
# A truncated file must never replace a good copy.
gzip -t "$partial"
mv "$partial" "$directory/$name"
echo "Saved $directory/$name"

find "$directory" -maxdepth 1 -type f -name 'deploydock-*.archive.gz' | sort -r | tail -n "+$((keep + 1))" | while IFS= read -r old; do
  rm -f -- "$old"
  echo "Removed $old"
done
