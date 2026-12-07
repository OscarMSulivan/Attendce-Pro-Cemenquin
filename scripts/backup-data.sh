#!/usr/bin/env bash
# Respaldo automático diario de CemenQtime (data/ -> .tar.gz con retención de 14 días)
# Uso manual:
#   ./scripts/backup-data.sh
# Cron diario a las 3:00 AM en Hostinger VPS:
#   0 3 * * * /ruta/al/repo/scripts/backup-data.sh >> /var/log/cemenqtime-backup.log 2>&1
# Opcional para copiar fuera del VPS con rclone (Google Drive / S3 / Backblaze):
#   RCLONE_REMOTE="gdrive:CemenQtimeBackups" ./scripts/backup-data.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

DATA_DIR="${CEMENQTIME_DATA_DIR:-${REPO_DIR}/data}"
if [ ! -d "${DATA_DIR}" ] && [ -d "${HOME}/.cemenqtime_data" ]; then
  DATA_DIR="${HOME}/.cemenqtime_data"
fi

if [ ! -d "${DATA_DIR}" ]; then
  echo "[CemenQtime Backup] ERROR: No se encontró carpeta de datos en ${DATA_DIR}" >&2
  exit 1
fi

BACKUP_DIR="${CEMENQTIME_BACKUP_DIR:-${HOME}/cemenqtime_backups}"
RETENTION_DAYS="${CEMENQTIME_BACKUP_RETENTION_DAYS:-14}"
mkdir -p "${BACKUP_DIR}"

STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="${BACKUP_DIR}/cemenqtime-backup-${STAMP}.tar.gz"

tar -czf "${ARCHIVE}" --exclude='*.tmp.*' -C "${DATA_DIR}" .
chmod 600 "${ARCHIVE}"

SIZE="$(du -h "${ARCHIVE}" | cut -f1)"
echo "[CemenQtime Backup] $(date -Is) OK: ${ARCHIVE} (${SIZE})"

# Limpiar respaldos locales más antiguos que RETENTION_DAYS
find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'cemenqtime-backup-*.tar.gz' -mtime +"${RETENTION_DAYS}" -delete

# Copia opcional fuera del VPS si RCLONE_REMOTE está definido y rclone está instalado
if [ -n "${RCLONE_REMOTE:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    rclone copy "${ARCHIVE}" "${RCLONE_REMOTE}"
    echo "[CemenQtime Backup] $(date -Is) Copiado a remoto: ${RCLONE_REMOTE}"
  else
    echo "[CemenQtime Backup] AVISO: RCLONE_REMOTE definido pero 'rclone' no está instalado." >&2
  fi
fi
