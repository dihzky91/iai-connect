CREATE TABLE IF NOT EXISTS admin_users (
  username VARCHAR(100) PRIMARY KEY,
  password_hash CHAR(129) CHARACTER SET ascii NOT NULL,
  role ENUM('admin', 'viewer') NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  username VARCHAR(100) NOT NULL,
  expires_at DATETIME NOT NULL,
  INDEX (expires_at),
  FOREIGN KEY (username) REFERENCES admin_users (username) ON DELETE CASCADE
) ENGINE=InnoDB;
