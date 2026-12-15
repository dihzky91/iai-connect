CREATE TABLE IF NOT EXISTS poc_jobs (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  available_at DATETIME(3) NOT NULL,
  completed_at DATETIME(3) NULL,
  INDEX pending_jobs (completed_at, available_at, id)
) ENGINE=InnoDB;
