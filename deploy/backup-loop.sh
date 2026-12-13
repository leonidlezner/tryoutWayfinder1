#!/bin/sh
# Runs deploy/backup.sh once a day at BACKUP_HOUR (UTC, default 03) and keeps running if a night fails.
BACKUP_HOUR="${BACKUP_HOUR:-03}"
while true; do
  now=$(date -u +%s)
  today=$(date -u +%Y-%m-%d)
  next=$(date -u -d "$today $BACKUP_HOUR:00:00" +%s 2>/dev/null || date -u -j -f "%Y-%m-%d %H:%M:%S" "$today $BACKUP_HOUR:00:00" +%s)
  [ "$next" -le "$now" ] && next=$((next + 86400))
  echo "backup: next run in $((next - now)) seconds"
  sleep $((next - now))
  /app/deploy/backup.sh || echo "backup: FAILED, will try again tomorrow" >&2
done
