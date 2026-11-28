-- PostgreSQL Schema (auto-created by backend/db.js when DATABASE_URL is set)
CREATE TABLE IF NOT EXISTS admins (
  id SERIAL PRIMARY KEY,
  username VARCHAR(100) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(50) DEFAULT 'admin',
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS workstations (
  id VARCHAR(50) PRIMARY KEY,
  user_type VARCHAR(50) DEFAULT 'System User',
  ownership VARCHAR(30) DEFAULT 'Own',
  bay VARCHAR(150) NOT NULL,
  emp_name VARCHAR(150) DEFAULT 'Unassigned',
  emp_id VARCHAR(50) DEFAULT '-',
  monitor_1 TEXT DEFAULT '-',
  monitor_2 TEXT DEFAULT '-',
  keyboard TEXT DEFAULT '-',
  mouse TEXT DEFAULT '-',
  system TEXT DEFAULT '-',
  other TEXT DEFAULT '-',
  custom_devices JSONB DEFAULT '[]'::jsonb,
  status VARCHAR(30) DEFAULT 'Active',
  notes TEXT DEFAULT '',
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
  key VARCHAR(100) PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
