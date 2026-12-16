CREATE TABLE IF NOT EXISTS gateway_applications (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  name VARCHAR(100) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS gateway_api_keys (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  label VARCHAR(100) NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  revoked_at DATETIME(3) NULL,
  FOREIGN KEY (application_id) REFERENCES gateway_applications (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS gateway_application_jobs (
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  PRIMARY KEY (application_id, request_id),
  FOREIGN KEY (application_id) REFERENCES gateway_applications (id),
  FOREIGN KEY (job_id) REFERENCES poc_jobs (id) ON DELETE CASCADE
) ENGINE=InnoDB;
