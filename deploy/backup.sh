#!/bin/sh
# Nightly backup: snapshot the data directory, then push the snapshot off-site.
#
#   RESTIC_REPOSITORY (+ RESTIC_PASSWORD, and whatever your backend needs)  -> restic
#   RCLONE_REMOTE (for example  b2:my-bucket/photos)                       -> rclone sync
#
# Exits non-zero on any failure so cron, systemd or Docker restarts make it visible.
set -eu

BACKUP_CLI="${BACKUP_CLI:-node /app/dist/cli.js}"
STAGING="${BACKUP_STAGING:-/backup/staging}"

if [ -z "${RESTIC_REPOSITORY:-}" ] && [ -z "${RCLONE_REMOTE:-}" ]; then
  echo "backup: set RESTIC_REPOSITORY (restic) or RCLONE_REMOTE (rclone) to say where the off-site copy goes." >&2
  exit 2
fi

echo "backup: taking a snapshot into $STAGING"
# shellcheck disable=SC2086
$BACKUP_CLI backup --to="$STAGING"

if [ -n "${RESTIC_REPOSITORY:-}" ]; then
  restic backup "$STAGING" --tag photo-site
  restic forget --tag photo-site --keep-daily "${KEEP_DAILY:-7}" --keep-weekly "${KEEP_WEEKLY:-4}" --keep-monthly "${KEEP_MONTHLY:-6}" --prune
else
  rclone sync "$STAGING" "$RCLONE_REMOTE"
fi
echo "backup: done"
