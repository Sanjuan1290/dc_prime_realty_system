CREATE TABLE IF NOT EXISTS employee_government_ids (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id int unsigned NOT NULL,
  id_type enum('sss','philhealth','pagibig','tin','national_id','passport','drivers_license','other') NOT NULL,
  number_encrypted varbinary(256) DEFAULT NULL,
  number_last_four varchar(4) DEFAULT NULL,
  registered_name varchar(180) DEFAULT NULL,
  issued_on date DEFAULT NULL,
  expires_on date DEFAULT NULL,
  remarks varchar(1000) DEFAULT NULL,
  review_status enum('not_provided','details_added','document_uploaded','pending_hr_review','hr_reviewed','needs_update','rejected') NOT NULL DEFAULT 'not_provided',
  reviewed_by int unsigned DEFAULT NULL,
  reviewed_at datetime DEFAULT NULL,
  review_remarks varchar(1000) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY employee_id_type (employee_id,id_type),
  FOREIGN KEY (employee_id) REFERENCES employees(employee_id),
  FOREIGN KEY (reviewed_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_government_id_documents (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  government_id int unsigned NOT NULL,
  download_name varchar(190) NOT NULL,
  storage_key char(36) NOT NULL,
  wrapped_key varbinary(64) DEFAULT NULL,
  mime_type varchar(32) NOT NULL,
  file_size int unsigned NOT NULL,
  uploaded_by int unsigned NOT NULL,
  uploaded_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  version int unsigned NOT NULL DEFAULT 1,
  replaces_id int unsigned DEFAULT NULL,
  document_status enum('active','replaced','removed','purged') NOT NULL DEFAULT 'active',
  retired_by int unsigned DEFAULT NULL,
  retired_at datetime DEFAULT NULL,
  retirement_reason varchar(1000) DEFAULT NULL,
  purged_at datetime DEFAULT NULL,
  UNIQUE KEY doc_storage_key (storage_key),
  UNIQUE KEY doc_replacement (replaces_id),
  KEY doc_record_status (government_id,document_status),
  KEY doc_retention (document_status,retired_at,id),
  FOREIGN KEY (government_id) REFERENCES employee_government_ids(id),
  FOREIGN KEY (replaces_id) REFERENCES employee_government_id_documents(id),
  FOREIGN KEY (uploaded_by) REFERENCES hr_users(id),
  FOREIGN KEY (retired_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

INSERT IGNORE INTO hr_permissions(permission_code,description) VALUES
  ('employees.government_ids.view','View masked government ID details and documents'),
  ('employees.government_ids.manage','Manage government ID details and files'),
  ('employees.government_ids.reveal','Reveal complete government ID numbers'),
  ('employees.government_ids.review','Review government ID records and documents');

INSERT IGNORE INTO hr_role_permissions(role_code,permission_code)
  SELECT r.role_code,p.permission_code FROM hr_roles r CROSS JOIN hr_permissions p
  WHERE r.role_code='hr_admin' AND p.permission_code IN
    ('employees.government_ids.view','employees.government_ids.manage','employees.government_ids.reveal','employees.government_ids.review');
