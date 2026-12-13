#!/bin/bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-backups}"
POSTGRES_USER="${POSTGRES_USER:-runflow}"
POSTGRES_DB="${POSTGRES_DB:-runflow}"

# Check if a backup file was provided
if [ -z "${1:-}" ]; then
  echo "Usage: ./restore.sh <backup_filename>"
  echo "Example: ./restore.sh backup_2024-01-01.sql.gz"
  echo "Available backups:"
  ls -lh "$BACKUP_DIR/"
  exit 1
fi

BACKUP_FILE="$1"

if [[ ! "$BACKUP_FILE" =~ ^[A-Za-z0-9._-]+\.sql\.gz$ ]] || [[ "$BACKUP_FILE" == .* ]] || [[ "$BACKUP_FILE" == *..* ]]; then
  echo "Error: Invalid backup filename '$BACKUP_FILE'. Must match ^[A-Za-z0-9._-]+\.sql\.gz$ without leading dot or '..'"
  exit 1
fi

# Check if the file exists in the backups directory
if [ ! -f "$BACKUP_DIR/$BACKUP_FILE" ]; then
  echo "Error: Backup file '$BACKUP_DIR/$BACKUP_FILE' not found."
  exit 1
fi

echo "WARNING: This will overwrite database '$POSTGRES_DB' (user '$POSTGRES_USER') with the contents of $BACKUP_FILE."
read -p "Are you sure you want to proceed? (y/N) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
  echo "Restore cancelled."
  exit 1
fi

echo "Stopping app service..."
docker compose stop app

echo "Restoring database..."
# We use the backup container to perform the restore to ensure compatibility.
# The backup container mounts ./backups to /backups and carries POSTGRES_PASSWORD, POSTGRES_USER, and POSTGRES_DB in its env.
if docker compose run --rm \
  -e POSTGRES_USER="$POSTGRES_USER" \
  -e POSTGRES_DB="$POSTGRES_DB" \
  backup sh -c 'export PGPASSWORD="$POSTGRES_PASSWORD"; zcat "/backups/$1" | psql -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB"' -- "$BACKUP_FILE"; then
    echo "Restore completed successfully."
else
    echo "Restore failed."
    docker compose start app
    exit 1
fi

echo "Restarting app service..."
docker compose start app
echo "Done."
