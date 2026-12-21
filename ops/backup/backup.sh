#!/bin/sh
# hourpay-backup daily   wait for BACKUP_HOUR (UTC) each day, then back up (the container's normal mode)
# hourpay-backup once    back up now, then exit (first run, testing, or before a risky change)
# hourpay-backup fetch   put the files (not the database) from the last backup back in /data, then exit
#
# Settings (environment):
#   RESTIC_REPOSITORY   where backups go, e.g. s3:https://<endpoint>/<bucket>/hourpay   (required)
#   RESTIC_PASSWORD     encrypts the backups. Keep a copy outside the server: without it nothing can be restored (required)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY   the bucket's access key (any S3-compatible storage)
#   DATABASE_URL        dump this database too; set it empty when the database host already backs it up.
#                       Not set at all: DEFAULT_DATABASE_URL (docker-compose.yml points it at its own database)
#   BACKUP_HOUR         UTC hour to run, default 2 (3am in Lagos)
#   BACKUP_PING_URL     optional: fetched after each good backup, so a monitor can alert when one is missed
set -eu

[ -n "${DATABASE_URL+set}" ] || DATABASE_URL="${DEFAULT_DATABASE_URL:-}"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) backup: $*"; }

if [ -z "${RESTIC_REPOSITORY:-}" ] || [ -z "${RESTIC_PASSWORD:-}" ]; then
  [ "${1:-daily}" = daily ] || { log "set RESTIC_REPOSITORY and RESTIC_PASSWORD"; exit 1; }
  # Stay up and say so loudly, instead of crash-looping: the logs and the runbook check catch it.
  while true; do log "BACKUPS ARE OFF: set RESTIC_REPOSITORY and RESTIC_PASSWORD (docs/22-launch-runbook.md)"; sleep 3600; done
fi

backup() {
  restic cat config >/dev/null 2>&1 || { log "first run: creating the repository"; restic init; }
  set -- /data
  if [ -n "${DATABASE_URL:-}" ]; then
    log "dumping the database"
    # Hourpay's own tables are all in "public"; Supabase's internal schemas belong to Supabase.
    pg_dump --format=custom --schema=public --no-owner --no-privileges --file=/backup/hourpay.dump "$DATABASE_URL"
    pg_restore --list /backup/hourpay.dump | grep -q 'TABLE DATA public schema_migrations' || { log "this isn't Hourpay's database: no tables in the dump"; exit 1; }
    set -- /data /backup/hourpay.dump
  fi
  log "sending $*"
  restic backup --host hourpay --tag hourpay "$@"
  rm -f /backup/hourpay.dump
  # Keep two weeks of nightlies, two months of weeklies and a year of monthlies.
  restic forget --host hourpay --tag hourpay --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
  # Read back a small slice each night, so damaged storage is found before it's needed.
  restic check --read-data-subset=2%
  if [ -n "${BACKUP_PING_URL:-}" ]; then wget -q -O /dev/null "$BACKUP_PING_URL" || log "couldn't reach BACKUP_PING_URL"; fi
  log "done"
}

fetch() {
  if restic snapshots --host hourpay --json 2>/dev/null | grep -q '"short_id"'; then
    restic restore latest --host hourpay --target / --include /data
    chmod -R a+rwX /data # the next step runs as another user
  else
    log "no earlier backup yet"
  fi
}

case "${1:-daily}" in
  once) backup ;;
  fetch) fetch ;;
  daily)
    hour="${BACKUP_HOUR:-2}"
    log "running every day at ${hour}:00 UTC"
    last=""
    while true; do
      today="$(date -u +%Y-%m-%d)"
      if [ "$(date -u +%H | sed 's/^0//')" = "$(echo "$hour" | sed 's/^0//')" ] && [ "$last" != "$today" ]; then
        # Its own process, so any failed step stops that night's run (inside "if", sh ignores set -e). A failed night
        # is logged and tried again tomorrow; the ping isn't sent, so a monitor notices.
        "$0" once || log "FAILED, see above"
        last="$today"
      fi
      sleep 300
    done ;;
  *) echo "usage: hourpay-backup [daily|once|fetch]" >&2; exit 2 ;;
esac
