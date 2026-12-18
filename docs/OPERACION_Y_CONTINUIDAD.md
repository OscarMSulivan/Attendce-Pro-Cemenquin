# Guía de Operación, Continuidad y Gobernanza — CemenQtime

Este documento cubre los controles operativos y de continuidad recomendados en el diagnóstico operacional (`C2`, `C3`, `C6` y continuidad de respaldos).

---

## 1. Propiedad del Repositorio en Organización de la Empresa (`C2`)

Para evitar dependencia de una cuenta personal de GitHub:

1. Crear una organización en GitHub para la empresa (por ejemplo `cemenquin-mx`) con al menos **2 propietarios (Owners)** (Dirección / TI y RH).
2. En el repositorio actual (`Settings → General → Danger Zone → Transfer ownership`), transferir el repositorio a la organización de Cemenquin.
3. Confirmar que la visibilidad del repositorio sea **Private**.
4. Activar **Branch Protection Rules** en `main` (`Settings → Branches → Add branch protection rule`):
   - Marcar **Require a pull request before merging** (mínimo 1 revisor).
   - Marcar **Require status checks to pass before merging** y seleccionar el check **`verify`** (del workflow `.github/workflows/ci.yml`).
   - Marcar **Do not allow bypassing the above settings**.
5. Reconectar el despliegue en Hostinger hPanel apuntando a la nueva URL de la organización.

---

## 2. Pipeline de Integración Continua (`C3`)

Cada `push` o `Pull Request` hacia `main` ejecuta automáticamente [`.github/workflows/ci.yml`](../.github/workflows/ci.yml):

1. `npm ci` — instalación reproducible con `package-lock.json`.
2. `npm test` — pruebas automáticas de seguridad, cálculos de nómina LFT, biométricos, evaluaciones y capa MySQL.
3. `npm run lint` — verificación estricta de tipos TypeScript (`tsc --noEmit`).
4. `npm run build` — compilación de producción (`vite build` + `esbuild`).
5. `npm audit --omit=dev --audit-level=critical` — bloquea vulnerabilidades críticas en producción.

---

## 3. Respaldos Externos de MySQL (Continuidad)

El script [`scripts/backup-mysql.ts`](../scripts/backup-mysql.ts) genera un respaldo comprimido (`.json.gz`) con las 12 tablas del sistema sin requerir `mysqldump`:

```bash
# Ejecución manual (guarda en ./backups y conserva los últimos 14 respaldos)
npm run backup:mysql

# Personalizar destino y retención
BACKUP_DIR=/ruta/segura/backups BACKUP_RETENTION_COUNT=30 npm run backup:mysql
```

### Programación recomendada en Hostinger
1. Crear un **Cron Job** diario (ej. `0 3 * * *` a las 03:00 AM) que ejecute `npm run backup:mysql` desde la carpeta de la aplicación.
2. Configurar sincronización hacia almacenamiento externo (Google Drive, S3 o descarga semanal a equipo de TI) para que exista una copia **fuera del servidor de Hostinger**.
3. Probar la restauración de un respaldo al menos una vez por trimestre.

---

## 4. Variables de Entorno de Producción y Rotación de Secretos

Verificar que en Hostinger estén configuradas y se roten periódicamente:

| Variable | Uso | Obligatoria en Prod |
|---|---|---|
| `NODE_ENV=production` | Activa modo producción, oculta detalles internos y refuerza cookies/headers. | Sí |
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` | Conexión a base de datos MySQL en Hostinger. | Sí |
| `PORTAL_URL=https://recursoshumanos.cemenquin.tech` | URL oficial para enlaces en correos e invitaciones (evita Host Header Injection). | Sí |
| `WHATSAPP_APP_SECRET` | Valida firma `X-Hub-Signature-256` del webhook de Meta WhatsApp. | Sí (si usa bot) |
| `ADMS_ALLOW_AUTO_REGISTER` | Mantener vacía o `false`. Solo poner `true` temporalmente al dar de alta relojes nuevos. | No (`false` por defecto) |
| `SESSION_IDLE_TIMEOUT_SEC` | Tiempo de inactividad en segundos (por defecto `360` = 6 min). | No |

---

## 5. Estado de Dependencias (`C6`)

- `mysql2` actualizado a **`3.27.0`** (cierra CVE de severidad alta en servidor).
- `xlsx` (SheetJS vulnerable) ya fue eliminado del proyecto y sustituido por `exceljs` + lector BIFF8 propio (`src/utils/biff8Reader.ts`).
- Nota sobre `exceljs@4.4.0`: sus alertas transitivas (`unzipper`/`archiver`/`glob`) se ejecutan exclusivamente en el navegador del usuario (no en el servidor Node.js) y no tienen versión mayor sin ruptura en `npm`; mantener vigilancia para futuras versiones `exceljs@5.x`.
