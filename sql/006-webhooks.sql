CREATE TABLE IF NOT EXISTS gateway_webhooks (
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  revision CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  callback_url VARCHAR(300) NOT NULL,
  signing_secret VARBINARY(512) NOT NULL,
  FOREIGN KEY (application_id) REFERENCES gateway_applications (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS gateway_webhook_events (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  job_status ENUM('completed', 'failed') NOT NULL,
  occurred_at DATETIME(3) NOT NULL,
  next_attempt_at DATETIME(3) NOT NULL,
  claim_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  claim_until DATETIME(3) NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  delivery_status ENUM('pending', 'delivered', 'failed', 'cancelled') NOT NULL DEFAULT 'pending',
  INDEX webhook_ready (delivery_status, next_attempt_at),
  INDEX webhook_history (application_id, occurred_at),
  FOREIGN KEY (application_id) REFERENCES gateway_applications (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS gateway_webhook_attempts (
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  attempt_no TINYINT UNSIGNED NOT NULL,
  attempted_at DATETIME(3) NOT NULL,
  http_status SMALLINT UNSIGNED NULL,
  outcome ENUM('delivered', 'retry', 'failed') NOT NULL,
  PRIMARY KEY (event_id, attempt_no),
  FOREIGN KEY (event_id) REFERENCES gateway_webhook_events (id)
) ENGINE=InnoDB;
