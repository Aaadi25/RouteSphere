#!/usr/bin/env bash
# Managed Postgres (Neon) backup + restore verification using connection URLs (no docker needed).
#   SOURCE_URL = Neon DIRECT url (sslmode=require)   VERIFY_URL = a scratch database you can drop (e.g. local postgres or a Neon branch)
# Usage: SOURCE_URL=... VERIFY_URL=... ./infra/backup-url.sh
set -euo pipefail
: "${SOURCE_URL:?set SOURCE_URL}"; : "${VERIFY_URL:?set VERIFY_URL}"
mkdir -p backups; f="backups/routesphere-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump "$SOURCE_URL" -Fc --no-owner -f "$f"; [ -s "$f" ] || { echo "empty backup" >&2; exit 1; }
echo "backup ok: $f ($(du -h "$f" | cut -f1)) sha256=$(sha256sum "$f" | cut -c1-16)"
psql "$VERIFY_URL" -v ON_ERROR_STOP=1 -qc "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;"
pg_restore --no-owner -d "$VERIFY_URL" "$f"
for t in organizations users shipments shipment_events gps_events vehicles maintenance_records audit_logs; do
  echo "$t source=$(psql "$SOURCE_URL" -tAc "SELECT count(*) FROM $t") restored=$(psql "$VERIFY_URL" -tAc "SELECT count(*) FROM $t")"
done
echo "restore verification finished $(date -u +%FT%TZ)"
