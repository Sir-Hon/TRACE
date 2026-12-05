-- TRACE database schema (MySQL 8 / MariaDB 10.4+).
-- Safe to run more than once: every statement is CREATE ... IF NOT EXISTS.
-- Timestamps are Unix epoch MILLISECONDS stored as BIGINT, so the audit-log
-- hash covers exactly the value that is stored.
--
-- Create the database first (or let your host do it), then apply this file:
--   php scripts/install.php        (reads the DB_* environment variables)

CREATE TABLE IF NOT EXISTS users (
  id          VARCHAR(32)  NOT NULL,
  id_number   VARCHAR(40)  NOT NULL,
  email       VARCHAR(190) NOT NULL,
  name        VARCHAR(120) NOT NULL,
  pw_hash     VARCHAR(255) NOT NULL,
  created_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_id_number (id_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS classes (
  id          VARCHAR(32)  NOT NULL,
  code        VARCHAR(12)  NOT NULL,
  title       VARCHAR(120) NOT NULL,
  section     VARCHAR(60)  NOT NULL DEFAULT '',
  join_code   CHAR(6)      NOT NULL,
  teacher_id  VARCHAR(32)  NOT NULL,
  color       VARCHAR(9)   NOT NULL DEFAULT '#0d9488',
  passing     DECIMAL(5,1) NOT NULL DEFAULT 75.0,
  created_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_classes_join_code (join_code),
  KEY idx_classes_teacher (teacher_id),
  CONSTRAINT fk_classes_teacher FOREIGN KEY (teacher_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS components (
  id          VARCHAR(32)  NOT NULL,
  class_id    VARCHAR(32)  NOT NULL,
  name        VARCHAR(40)  NOT NULL,
  weight      DECIMAL(5,1) NOT NULL,
  position    INT          NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_components_class (class_id, position),
  CONSTRAINT fk_components_class FOREIGN KEY (class_id) REFERENCES classes (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS enrollments (
  class_id    VARCHAR(32)  NOT NULL,
  student_id  VARCHAR(32)  NOT NULL,
  joined_at   BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (class_id, student_id),
  KEY idx_enrollments_student (student_id),
  CONSTRAINT fk_enrollments_class FOREIGN KEY (class_id) REFERENCES classes (id),
  CONSTRAINT fk_enrollments_student FOREIGN KEY (student_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS assessments (
  id            VARCHAR(32)  NOT NULL,
  class_id      VARCHAR(32)  NOT NULL,
  component_id  VARCHAR(32)  NOT NULL,
  title         VARCHAR(80)  NOT NULL,
  max_points    DECIMAL(6,1) NOT NULL,
  due_at        BIGINT UNSIGNED NULL,
  created_at    BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_assessments_title (class_id, title),
  KEY idx_assessments_component (component_id),
  CONSTRAINT fk_assessments_class FOREIGN KEY (class_id) REFERENCES classes (id),
  CONSTRAINT fk_assessments_component FOREIGN KEY (component_id) REFERENCES components (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Current score per student per item. Every change is also appended to audit_log.
CREATE TABLE IF NOT EXISTS scores (
  assessment_id VARCHAR(32)  NOT NULL,
  student_id    VARCHAR(32)  NOT NULL,
  value         DECIMAL(6,1) NOT NULL,
  updated_at    BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (assessment_id, student_id),
  KEY idx_scores_student (student_id),
  CONSTRAINT fk_scores_assessment FOREIGN KEY (assessment_id) REFERENCES assessments (id),
  CONSTRAINT fk_scores_student FOREIGN KEY (student_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Append-only, hash-chained audit trail. No foreign keys on purpose: history
-- must never be blocked or cascaded away by changes elsewhere.
CREATE TABLE IF NOT EXISTS audit_log (
  n             BIGINT UNSIGNED NOT NULL,
  at            BIGINT UNSIGNED NOT NULL,
  class_id      VARCHAR(32)  NOT NULL,
  assessment_id VARCHAR(32)  NULL,
  student_id    VARCHAR(32)  NULL,
  action        VARCHAR(12)  NOT NULL,
  old_value     DECIMAL(6,1) NULL,
  new_value     DECIMAL(6,1) NULL,
  by_user       VARCHAR(32)  NOT NULL,
  by_name       VARCHAR(120) NOT NULL,
  reason        TEXT         NOT NULL,
  concern_id    VARCHAR(32)  NULL,
  prev_hash     CHAR(64)     NOT NULL,
  hash          CHAR(64)     NOT NULL,
  PRIMARY KEY (n),
  KEY idx_audit_class (class_id, n),
  KEY idx_audit_student (student_id, n)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row: the newest entry's number and hash. Detects a deleted tail.
-- Also the lock that serialises appends to the chain.
CREATE TABLE IF NOT EXISTS audit_head (
  id          TINYINT UNSIGNED NOT NULL,
  last_n      BIGINT UNSIGNED  NOT NULL,
  last_hash   CHAR(64)         NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO audit_head (id, last_n, last_hash)
VALUES (1, 0, '0000000000000000000000000000000000000000000000000000000000000000');

CREATE TABLE IF NOT EXISTS concerns (
  id               VARCHAR(32)  NOT NULL,
  class_id         VARCHAR(32)  NOT NULL,
  student_id       VARCHAR(32)  NOT NULL,
  assessment_id    VARCHAR(32)  NOT NULL,
  reason           TEXT         NOT NULL,
  status           VARCHAR(10)  NOT NULL DEFAULT 'pending',
  score_at_filing  DECIMAL(6,1) NULL,
  created_at       BIGINT UNSIGNED NOT NULL,
  decided_by       VARCHAR(32)  NULL,
  decided_by_name  VARCHAR(120) NULL,
  decided_at       BIGINT UNSIGNED NULL,
  decision_reason  TEXT         NULL,
  decision_old     DECIMAL(6,1) NULL,
  decision_new     DECIMAL(6,1) NULL,
  PRIMARY KEY (id),
  KEY idx_concerns_class (class_id, status),
  KEY idx_concerns_student (student_id, assessment_id, status),
  CONSTRAINT fk_concerns_class FOREIGN KEY (class_id) REFERENCES classes (id),
  CONSTRAINT fk_concerns_student FOREIGN KEY (student_id) REFERENCES users (id),
  CONSTRAINT fk_concerns_assessment FOREIGN KEY (assessment_id) REFERENCES assessments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Proof files live in their own table so listing concerns never loads the bytes.
CREATE TABLE IF NOT EXISTS concern_proofs (
  concern_id  VARCHAR(32)  NOT NULL,
  name        VARCHAR(120) NOT NULL,
  mime        VARCHAR(60)  NOT NULL,
  bytes       MEDIUMBLOB   NOT NULL,
  PRIMARY KEY (concern_id),
  CONSTRAINT fk_proofs_concern FOREIGN KEY (concern_id) REFERENCES concerns (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notifications (
  id          VARCHAR(32)  NOT NULL,
  user_id     VARCHAR(32)  NOT NULL,
  text        VARCHAR(500) NOT NULL,
  link        VARCHAR(200) NOT NULL DEFAULT '',
  at          BIGINT UNSIGNED NOT NULL,
  is_read     TINYINT(1)   NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_notifications_user (user_id, at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sliding-window throttle for login, sign-up and class-code guessing.
CREATE TABLE IF NOT EXISTS rate_events (
  bucket      CHAR(64)     NOT NULL,
  at          BIGINT UNSIGNED NOT NULL,
  KEY idx_rate_bucket (bucket, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
