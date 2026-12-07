import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

const CM_CREATE_TABLES = [
  `CREATE TABLE STUDENT (
    student_id INT NOT NULL,
    full_name VARCHAR(100) NOT NULL,
    faculty VARCHAR(100) NOT NULL,
    year INT NOT NULL,
    CONSTRAINT pk_cm_student PRIMARY KEY (student_id),
    CONSTRAINT chk_cm_student_year CHECK (year BETWEEN 1 AND 4)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CLUB (
    club_id INT NOT NULL,
    club_name VARCHAR(150) NOT NULL,
    category VARCHAR(100) NOT NULL,
    founded_date DATE NOT NULL,
    CONSTRAINT pk_cm_club PRIMARY KEY (club_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE MEMBERSHIP (
    membership_id INT NOT NULL,
    student_id INT NOT NULL,
    club_id INT NOT NULL,
    registered_date DATE NOT NULL,
    status VARCHAR(20) NOT NULL,
    CONSTRAINT pk_cm_membership PRIMARY KEY (membership_id),
    CONSTRAINT uq_cm_student_club UNIQUE (student_id, club_id),
    CONSTRAINT fk_cm_mem_student FOREIGN KEY (student_id) REFERENCES STUDENT(student_id)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT fk_cm_mem_club FOREIGN KEY (club_id) REFERENCES CLUB(club_id)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT chk_cm_mem_status CHECK (status IN ('approved', 'pending', 'rejected'))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

// Synthetic/practice dataset shared by GK 20261 Exam 1 & Exam 2 (no official INSERT script in materials/)
const CM_SYNTHETIC_SEED = [
  `INSERT INTO STUDENT (student_id, full_name, faculty, year) VALUES
    (101, 'Nguyen Van An', 'Computer Science', 1),
    (102, 'Tran Thi Binh', 'Computer Science', 2),
    (103, 'Le Minh Chau', 'Computer Science', 3),
    (104, 'Pham Quoc Dung', 'Computer Science', 4),
    (105, 'Hoang Gia Em', 'Data Science', 1),
    (106, 'Vu Thu Ha', 'Data Science', 2),
    (107, 'Dang Duc Hieu', 'Data Science', 3),
    (108, 'Bui Khanh Linh', 'Data Science', 4),
    (109, 'Do Thanh Long', 'Information Systems', 1),
    (110, 'Ngo Mai Phuong', 'Information Systems', 3),
    (111, 'Phan Anh Tuan', 'Information Systems', 4),
    (112, 'Truong Hai Yen', 'Computer Engineering', 2),
    (113, 'Dinh Quang Vinh', 'Computer Engineering', 3)`,

  `INSERT INTO CLUB (club_id, club_name, category, founded_date) VALUES
    (1, 'AI Research Club', 'Academic', '2020-09-10'),
    (2, 'Algorithm Club', 'Academic', '2019-10-01'),
    (3, 'English Club', 'Language', '2018-03-15'),
    (4, 'Japanese Club', 'Language', '2021-05-20'),
    (5, 'Football Club', 'Sports', '2017-11-01'),
    (6, 'Badminton Club', 'Sports', '2022-02-14'),
    (7, 'Green Volunteer', 'Volunteer', '2019-06-05'),
    (8, 'Robotics Lab', 'Academic', '2024-01-10')`,

  `INSERT INTO MEMBERSHIP (membership_id, student_id, club_id, registered_date, status) VALUES
    (1, 101, 1, '2025-02-10', 'approved'),
    (2, 102, 1, '2025-02-15', 'approved'),
    (3, 103, 1, '2025-03-01', 'approved'),
    (4, 104, 1, '2025-03-10', 'approved'),
    (5, 105, 1, '2025-04-05', 'approved'),
    (6, 109, 1, '2025-04-20', 'approved'),
    (7, 101, 2, '2025-05-01', 'pending'),
    (8, 106, 2, '2025-05-12', 'rejected'),
    (9, 101, 3, '2025-06-01', 'approved'),
    (10, 103, 3, '2025-06-15', 'approved'),
    (11, 107, 3, '2025-07-02', 'approved'),
    (12, 110, 3, '2025-07-20', 'approved'),
    (13, 112, 3, '2025-08-10', 'approved'),
    (14, 101, 4, '2025-09-05', 'pending'),
    (15, 104, 4, '2025-09-18', 'rejected'),
    (16, 101, 5, '2025-10-01', 'approved'),
    (17, 102, 5, '2025-10-12', 'approved'),
    (18, 106, 5, '2025-10-25', 'approved'),
    (19, 111, 5, '2025-11-03', 'approved'),
    (20, 112, 5, '2025-11-18', 'rejected'),
    (21, 102, 6, '2025-12-01', 'rejected'),
    (22, 103, 6, '2025-12-15', 'pending'),
    (23, 101, 7, '2026-01-10', 'approved'),
    (24, 105, 7, '2026-02-05', 'approved'),
    (25, 108, 7, '2026-03-01', 'pending'),
    (26, 109, 7, '2026-03-10', 'approved'),
    (27, 110, 7, '2026-03-15', 'pending'),
    (28, 108, 3, '2026-04-01', 'approved'),
    (29, 108, 5, '2026-04-05', 'approved'),
    (30, 108, 2, '2026-04-10', 'pending'),
    (31, 104, 7, '2025-11-20', 'approved'),
    (32, 103, 5, '2025-12-20', 'rejected')`,
];

export const CLUB_MEMBERSHIP_FULL: SqlDatasetDefinition = {
  id: 'club-membership-full',
  name: 'Club Membership (Dữ liệu mô phỏng dùng chung — GK 20261)',
  description:
    'Dữ liệu mô phỏng (synthetic/practice dataset) dùng chung cho Exam 1 & Exam 2 kỳ 20261 vì tài liệu gốc không kèm script INSERT. Bao phủ đủ 10 câu hỏi và 2 câu UPDATE/DELETE cuối đề.',
  isTestFixture: false,
  seedStatements: [...CM_CREATE_TABLES, ...CM_SYNTHETIC_SEED],
};

export const CLUB_MEMBERSHIP_GRADE_EDGE_V1: SqlDatasetDefinition = {
  id: 'club-membership-grade-edge-v1',
  name: 'Club Membership (Kiểm thử biên & đồng hạng — GK 20261)',
  description: 'Synthetic edge dataset for grading Club Membership Exam 1 & Exam 2.',
  isTestFixture: true,
  seedStatements: [
    ...CM_CREATE_TABLES,
    `INSERT INTO STUDENT (student_id, full_name, faculty, year) VALUES
      (1, 'Alice Nguyen', 'Computer Science', 1),
      (2, 'Bob Tran', 'Computer Science', 2),
      (3, 'Charlie Le', 'Computer Science', 3),
      (4, 'Daisy Pham', 'Computer Science', 4),
      (5, 'Evan Hoang', 'Data Science', 1),
      (6, 'Fiona Vu', 'Data Science', 3),
      (7, 'George Do', 'Information Systems', 2)`,
    `INSERT INTO CLUB (club_id, club_name, category, founded_date) VALUES
      (10, 'AI Club', 'Academic', '2020-01-01'),
      (11, 'Math Club', 'Academic', '2020-02-01'),
      (20, 'English Club', 'Language', '2019-01-01'),
      (21, 'French Club', 'Language', '2021-01-01'),
      (30, 'Chess Club', 'Sports', '2022-01-01')`,
    `INSERT INTO MEMBERSHIP (membership_id, student_id, club_id, registered_date, status) VALUES
      (1, 1, 10, '2025-01-15', 'approved'),
      (2, 2, 10, '2025-01-20', 'approved'),
      (3, 1, 11, '2025-02-01', 'pending'),
      (4, 1, 20, '2025-02-10', 'approved'),
      (5, 1, 30, '2025-03-01', 'approved'),
      (6, 1, 21, '2026-03-05', 'pending'),
      (7, 3, 11, '2025-04-01', 'approved'),
      (8, 4, 11, '2025-04-02', 'approved'),
      (9, 5, 20, '2025-09-10', 'rejected'),
      (10, 6, 30, '2025-10-15', 'rejected'),
      (11, 2, 20, '2025-11-01', 'approved'),
      (12, 2, 21, '2025-12-01', 'pending')`,
  ],
};

export const CLUB_MEMBERSHIP_DATASETS: SqlDatasetDefinition[] = [
  CLUB_MEMBERSHIP_FULL,
];

export const CLUB_MEMBERSHIP_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [CLUB_MEMBERSHIP_FULL.id]: CLUB_MEMBERSHIP_FULL,
  [CLUB_MEMBERSHIP_GRADE_EDGE_V1.id]: CLUB_MEMBERSHIP_GRADE_EDGE_V1,
};
