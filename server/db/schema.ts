/**
 * Esquema SQL relacional híbrido (12 tablas InnoDB utf8mb4) para CemenQtime.
 * Compatible tanto con MySQL 8.x como con MariaDB 10.x (Hostinger hPanel).
 * Las columnas clave están indexadas para filtros rápidos y `payload_json` (LONGTEXT)
 * conserva el 100% de los atributos flexibles de TypeScript sin pérdida de datos.
 */

export const MYSQL_SCHEMA_STATEMENTS: ReadonlyArray<{ table: string; sql: string }> = [
  {
    table: 'users',
    sql: `CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      username VARCHAR(128) NOT NULL DEFAULT '',
      email VARCHAR(191) NOT NULL DEFAULT '',
      employee_id VARCHAR(64) NOT NULL DEFAULT '',
      role VARCHAR(32) NOT NULL DEFAULT 'supervisor',
      active TINYINT(1) NOT NULL DEFAULT 1,
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_users_username (username),
      INDEX idx_users_email (email),
      INDEX idx_users_role (role)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'employees',
    sql: `CREATE TABLE IF NOT EXISTS employees (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      nombre VARCHAR(191) NOT NULL DEFAULT '',
      jefe VARCHAR(191) NOT NULL DEFAULT '',
      departamento VARCHAR(128) NOT NULL DEFAULT '',
      gerencia VARCHAR(128) NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'activo',
      empresa VARCHAR(128) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_emp_jefe (jefe),
      INDEX idx_emp_status (status),
      INDEX idx_emp_depto (departamento)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'incidents',
    sql: `CREATE TABLE IF NOT EXISTS incidents (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      employee_id VARCHAR(64) NOT NULL DEFAULT '',
      supervisor_name VARCHAR(191) NOT NULL DEFAULT '',
      status VARCHAR(64) NOT NULL DEFAULT '',
      created_at VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_inc_emp (employee_id),
      INDEX idx_inc_sup (supervisor_name),
      INDEX idx_inc_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'dispersals',
    sql: `CREATE TABLE IF NOT EXISTS dispersals (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      semana_numero VARCHAR(64) NOT NULL DEFAULT '',
      status VARCHAR(64) NOT NULL DEFAULT '',
      created_at VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_disp_semana (semana_numero),
      INDEX idx_disp_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'releases',
    sql: `CREATE TABLE IF NOT EXISTS releases (
      release_key VARCHAR(191) NOT NULL PRIMARY KEY,
      semana_numero VARCHAR(64) NOT NULL DEFAULT '',
      supervisor_name VARCHAR(191) NOT NULL DEFAULT '',
      status VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_rel_semana (semana_numero),
      INDEX idx_rel_sup (supervisor_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'evaluation_campaigns',
    sql: `CREATE TABLE IF NOT EXISTS evaluation_campaigns (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      anio_emision INT NOT NULL DEFAULT 0,
      status VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_eval_camp_anio (anio_emision)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'evaluation_records',
    sql: `CREATE TABLE IF NOT EXISTS evaluation_records (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      campaign_id VARCHAR(128) NOT NULL DEFAULT '',
      empleado_id VARCHAR(64) NOT NULL DEFAULT '',
      supervisor VARCHAR(191) NOT NULL DEFAULT '',
      status VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_eval_rec_camp (campaign_id),
      INDEX idx_eval_rec_emp (empleado_id),
      INDEX idx_eval_rec_sup (supervisor)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'field_checkins',
    sql: `CREATE TABLE IF NOT EXISTS field_checkins (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      employee_id VARCHAR(64) NOT NULL DEFAULT '',
      supervisor VARCHAR(191) NOT NULL DEFAULT '',
      fecha VARCHAR(32) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_fc_emp (employee_id),
      INDEX idx_fc_sup (supervisor),
      INDEX idx_fc_fecha (fecha)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'biometric_devices',
    sql: `CREATE TABLE IF NOT EXISTS biometric_devices (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      serial_number VARCHAR(128) NOT NULL DEFAULT '',
      connection_mode VARCHAR(32) NOT NULL DEFAULT 'adms',
      active TINYINT(1) NOT NULL DEFAULT 1,
      payload_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_bio_dev_sn (serial_number)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'biometric_punches',
    sql: `CREATE TABLE IF NOT EXISTS biometric_punches (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      employee_id VARCHAR(64) NOT NULL DEFAULT '',
      punch_date VARCHAR(16) NOT NULL DEFAULT '',
      punch_time VARCHAR(16) NOT NULL DEFAULT '',
      device_id VARCHAR(128) NOT NULL DEFAULT '',
      source VARCHAR(32) NOT NULL DEFAULT 'adms',
      payload_json LONGTEXT NOT NULL,
      INDEX idx_bio_emp_date (employee_id, punch_date),
      INDEX idx_bio_date (punch_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'audit_logs',
    sql: `CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(128) NOT NULL PRIMARY KEY,
      ts VARCHAR(64) NOT NULL DEFAULT '',
      category VARCHAR(32) NOT NULL DEFAULT 'system',
      action VARCHAR(96) NOT NULL DEFAULT '',
      actor_id VARCHAR(128) NOT NULL DEFAULT '',
      summary VARCHAR(512) NOT NULL DEFAULT '',
      meta_json LONGTEXT NULL,
      INDEX idx_audit_ts (ts),
      INDEX idx_audit_cat (category)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
  {
    table: 'app_state_kv',
    sql: `CREATE TABLE IF NOT EXISTS app_state_kv (
      state_key VARCHAR(128) NOT NULL PRIMARY KEY,
      value_json LONGTEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  },
];
