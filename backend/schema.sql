-- Optional PostgreSQL Schema (if you migrate from local JSON DB to PostgreSQL)
CREATE TABLE IF NOT EXISTS admins (
  id SERIAL PRIMARY KEY,
  username VARCHAR(100) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(50) DEFAULT 'admin',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS workstations (
  id VARCHAR(50) PRIMARY KEY,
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
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
