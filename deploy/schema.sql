CREATE TABLE IF NOT EXISTS traces (
  tenant TEXT NOT NULL,
  seq INTEGER NOT NULL,
  trace_id TEXT NOT NULL,
  body TEXT NOT NULL,
  received INTEGER DEFAULT (unixepoch()),
  PRIMARY KEY (tenant, seq),
  UNIQUE (tenant, trace_id)
);
