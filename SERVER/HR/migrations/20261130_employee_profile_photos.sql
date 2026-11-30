CREATE TABLE IF NOT EXISTS employee_profile_photos (
  employee_id INT UNSIGNED NOT NULL,
  photo_version CHAR(36) CHARACTER SET ascii NOT NULL,
  photo_bytes MEDIUMBLOB NOT NULL,
  PRIMARY KEY (employee_id),
  CONSTRAINT fk_employee_profile_photo_employee FOREIGN KEY (employee_id)
    REFERENCES employees (employee_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
