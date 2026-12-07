import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

// ── 1. GK 20212 (IT3290E) — LMS (Synthetic) ────────────────────────────────────
const LMS_20212_CREATE_TABLES: string[] = [
  `CREATE TABLE Students (
    student_id VARCHAR(20) NOT NULL,
    full_name VARCHAR(80) NOT NULL,
    date_of_birth DATE NOT NULL,
    gender VARCHAR(10) NOT NULL,
    hometown VARCHAR(80) NOT NULL,
    CONSTRAINT pk_lms_stu PRIMARY KEY (student_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Subjects (
    subject_code VARCHAR(20) NOT NULL,
    subject_name VARCHAR(80) NOT NULL,
    credits INT NOT NULL,
    factor DECIMAL(3,2) NOT NULL,
    CONSTRAINT pk_lms_sub PRIMARY KEY (subject_code),
    CONSTRAINT chk_lms_factor CHECK (factor BETWEEN 0.50 AND 1.00)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Enrollments (
    student_id VARCHAR(20) NOT NULL,
    subject_code VARCHAR(20) NOT NULL,
    midterm_score DECIMAL(4,2) NOT NULL,
    final_score DECIMAL(4,2) NOT NULL,
    CONSTRAINT pk_lms_enr PRIMARY KEY (student_id, subject_code),
    CONSTRAINT fk_lms_stu FOREIGN KEY (student_id) REFERENCES Students(student_id) ON DELETE CASCADE,
    CONSTRAINT fk_lms_sub FOREIGN KEY (subject_code) REFERENCES Subjects(subject_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const LMS_20212_SEED: string[] = [
  `INSERT INTO Students VALUES
    ('20171234', 'Alice Johnson', '1999-04-12', 'Female', 'Los Alamos, California'),
    ('20194881', 'Bob Smith', '2001-08-22', 'Male', 'Seattle, Washington'),
    ('20141000', 'Charlie Brown', '1996-01-15', 'Male', 'Los Alamos, California'),
    ('20201111', 'Diana Prince', '2002-05-30', 'Female', 'Boston, Massachusetts')`,

  `INSERT INTO Subjects VALUES
    ('IT3290E', 'Database Systems', 3, 0.70),
    ('IT3011E', 'Data Structures', 3, 0.60),
    ('IT4010E', 'Computer Networks', 3, 0.70)`,

  `INSERT INTO Enrollments VALUES
    ('20171234', 'IT3290E', 8.00, 9.00),
    ('20171234', 'IT3011E', 7.50, 8.50),
    ('20194881', 'IT3290E', 7.00, 8.50),
    ('20141000', 'IT3290E', 6.00, 7.00),
    ('20141000', 'IT4010E', 8.00, 8.00)`,
];

export const LMS_20212_EMPTY: SqlDatasetDefinition = {
  id: 'lms-20212-empty',
  name: 'GK 20212 IT3290E — LMS (Schema trống)',
  description: 'Schema trống cho đề GK 20212 Learning Management System.',
  isTestFixture: false,
  seedStatements: [],
};

export const LMS_20212_SYNTHETIC: SqlDatasetDefinition = {
  id: 'lms-20212-synthetic',
  name: 'GK 20212 IT3290E — LMS (Dữ liệu mô phỏng Synthetic)',
  description: 'Dữ liệu mô phỏng (Synthetic) cho đề GK 20212 Learning Management System.',
  isTestFixture: false,
  seedStatements: [...LMS_20212_CREATE_TABLES, ...LMS_20212_SEED],
};

// ── 2. GK 20212 (IT3290E) — Bookstore (Synthetic) ──────────────────────────────
const BOOKSTORE_20212_CREATE_TABLES: string[] = [
  `CREATE TABLE Books (
    book_code VARCHAR(20) NOT NULL,
    book_title VARCHAR(120) NOT NULL,
    year_of_publication INT NOT NULL,
    unit_price DECIMAL(10,2) NOT NULL,
    stock_quantity INT NOT NULL,
    CONSTRAINT pk_bs_book PRIMARY KEY (book_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Orders (
    order_number VARCHAR(20) NOT NULL,
    customer_name VARCHAR(80) NOT NULL,
    customer_phone VARCHAR(20) NOT NULL,
    customer_address VARCHAR(120) NOT NULL,
    date_of_purchase DATE NOT NULL,
    CONSTRAINT pk_bs_ord PRIMARY KEY (order_number)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE OrderDetails (
    order_number VARCHAR(20) NOT NULL,
    book_code VARCHAR(20) NOT NULL,
    quantity INT NOT NULL,
    CONSTRAINT pk_bs_od PRIMARY KEY (order_number, book_code),
    CONSTRAINT fk_bs_od_ord FOREIGN KEY (order_number) REFERENCES Orders(order_number),
    CONSTRAINT fk_bs_od_book FOREIGN KEY (book_code) REFERENCES Books(book_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const BOOKSTORE_20212_SEED: string[] = [
  `INSERT INTO Books VALUES
    ('B01', 'Gone with the wind', 2010, 500.00, 15),
    ('B02', 'Database Internals', 2021, 800.00, 10),
    ('B03', 'Designing Data-Intensive Applications', 2021, 1200.00, 8),
    ('B04', 'Classic SQL', 2012, 300.00, 5)`,

  `INSERT INTO Orders VALUES
    ('1234', 'Nguyen Van A', '0912552709', '1 Dai Co Viet, Ha Noi', '2021-05-10'),
    ('1235', 'Tran Thi B', '0988777666', '100 Cau Giay, Ha Noi', '2021-06-15'),
    ('1236', 'Nguyen Van A', '0912552709', '1 Dai Co Viet, Ha Noi', '2021-09-20')`,

  `INSERT INTO OrderDetails VALUES
    ('1234', 'B01', 2),
    ('1234', 'B02', 2),
    ('1235', 'B03', 1),
    ('1236', 'B03', 2)`,
];

export const BOOKSTORE_20212_EMPTY: SqlDatasetDefinition = {
  id: 'bookstore-20212-empty',
  name: 'GK 20212 IT3290E — Bookstore (Schema trống)',
  description: 'Schema trống cho đề GK 20212 Bookstore Management.',
  isTestFixture: false,
  seedStatements: [],
};

export const BOOKSTORE_20212_SYNTHETIC: SqlDatasetDefinition = {
  id: 'bookstore-20212-synthetic',
  name: 'GK 20212 IT3290E — Bookstore (Dữ liệu mô phỏng Synthetic)',
  description: 'Dữ liệu mô phỏng (Synthetic) cho đề GK 20212 Bookstore Management.',
  isTestFixture: false,
  seedStatements: [...BOOKSTORE_20212_CREATE_TABLES, ...BOOKSTORE_20212_SEED],
};

// ── 3. GK 20251 — English Test (Candidate / Take / Test — Synthetic) ──────────
const ENGLISH_20251_CREATE_TABLES: string[] = [
  `CREATE TABLE Candidate (
    CandidateID INT NOT NULL,
    FullName VARCHAR(40) NOT NULL,
    DoB DATE NOT NULL,
    Gender VARCHAR(8) NOT NULL,
    Email VARCHAR(50) NOT NULL,
    Phone VARCHAR(10) NOT NULL,
    CONSTRAINT pk_cand PRIMARY KEY (CandidateID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Test (
    TestID INT NOT NULL,
    Batch INT NOT NULL,
    TestDay DATE NOT NULL,
    Location VARCHAR(40) NOT NULL,
    CONSTRAINT pk_test PRIMARY KEY (TestID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Take (
    CandidateID INT NOT NULL,
    TestID INT NOT NULL,
    Listening FLOAT NOT NULL,
    Reading FLOAT NOT NULL,
    Writing FLOAT NOT NULL,
    Speaking FLOAT NOT NULL,
    OverallBandScore FLOAT NULL,
    CONSTRAINT pk_take PRIMARY KEY (CandidateID, TestID),
    CONSTRAINT fk_take_cand FOREIGN KEY (CandidateID) REFERENCES Candidate(CandidateID),
    CONSTRAINT fk_take_test FOREIGN KEY (TestID) REFERENCES Test(TestID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const ENGLISH_20251_SEED: string[] = [
  `INSERT INTO Candidate VALUES
    (1, 'Nguyễn Minh Anh', '2006-03-10', 'Female', 'anh@hust.edu.vn', '0911111111'),
    (2, 'Trần Hoàng Nam', '2006-07-22', 'Male', 'nam@hust.edu.vn', '0922222222'),
    (3, 'Lê Thu Hà', '2005-11-05', 'Female', 'ha@hust.edu.vn', '0933333333')`,

  `INSERT INTO Test VALUES
    (101, 25, '2025-03-10', 'HUST B1'),
    (102, 28, '2025-05-15', 'HUST D9'),
    (200, 29, '2025-06-01', 'HUST C7'),
    (103, 30, '2025-07-01', 'HUST B1')`,

  `INSERT INTO Take VALUES
    (1, 101, 7.5, 8.0, 6.5, 7.0, 7.25),
    (1, 102, 8.0, 8.0, 7.0, 7.5, 7.625),
    (1, 200, 8.0, 8.5, 7.5, 7.5, 7.875),
    (2, 101, 6.5, 7.0, 6.0, 6.5, 6.5),
    (3, 102, 7.0, 7.5, 6.5, 7.0, 7.0)`,
];

export const ENGLISH_20251_EMPTY: SqlDatasetDefinition = {
  id: 'english-20251-empty',
  name: 'GK 20251 — English Test (Schema trống)',
  description: 'Schema trống Candidate/Take/Test của GK 20251.',
  isTestFixture: false,
  seedStatements: [],
};

export const ENGLISH_20251_SYNTHETIC: SqlDatasetDefinition = {
  id: 'english-20251-synthetic',
  name: 'GK 20251 — English Test (Dữ liệu mô phỏng Synthetic)',
  description: 'Dữ liệu mô phỏng (Synthetic) cho đề GK 20251 (Candidate/Take/Test).',
  isTestFixture: false,
  seedStatements: [...ENGLISH_20251_CREATE_TABLES, ...ENGLISH_20251_SEED],
};

// ── 4. GK 20252 Đề 1 — Applicant / Result / Interview (Synthetic) ───────────────
const INTERVIEW_20252_CREATE_TABLES: string[] = [
  `CREATE TABLE Applicant (
    ApplicantID INT NOT NULL,
    FullName VARCHAR(40) NOT NULL,
    Gender VARCHAR(8) NOT NULL,
    DoB DATE NOT NULL,
    Email VARCHAR(50) NOT NULL,
    Position VARCHAR(30) NOT NULL,
    CONSTRAINT pk_app PRIMARY KEY (ApplicantID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Interview (
    InterviewID INT NOT NULL,
    RoundNo INT NOT NULL,
    InterviewDate DATE NOT NULL,
    Room VARCHAR(20) NOT NULL,
    CONSTRAINT pk_int PRIMARY KEY (InterviewID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Result (
    ApplicantID INT NOT NULL,
    InterviewID INT NOT NULL,
    Knowledge DECIMAL(3,1) NOT NULL,
    ProblemSolving DECIMAL(3,1) NOT NULL,
    Communication DECIMAL(3,1) NOT NULL,
    Professionalism DECIMAL(3,1) NOT NULL,
    FinalScore DECIMAL(3,1) NULL,
    CONSTRAINT pk_res PRIMARY KEY (ApplicantID, InterviewID),
    CONSTRAINT fk_res_app FOREIGN KEY (ApplicantID) REFERENCES Applicant(ApplicantID),
    CONSTRAINT fk_res_int FOREIGN KEY (InterviewID) REFERENCES Interview(InterviewID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const INTERVIEW_20252_SEED: string[] = [
  `INSERT INTO Applicant VALUES
    (1, 'Nguyễn Thị Lan', 'Female', '1999-04-15', 'lan@corp.vn', 'Backend Dev'),
    (2, 'Phạm Đức Anh', 'Male', '1999-09-20', 'anh@corp.vn', 'Data Engineer'),
    (3, 'Lê Minh Ngọc', 'Female', '2001-02-11', 'ngoc@corp.vn', 'QA Engineer')`,

  `INSERT INTO Interview VALUES
    (501, 5, '2025-03-01', 'P.301'),
    (502, 7, '2025-04-10', 'P.302'),
    (610, 8, '2025-05-05', 'P.305')`,

  `INSERT INTO Result VALUES
    (1, 501, 8.0, 8.5, 9.0, 8.5, 8.5),
    (1, 502, 8.5, 8.5, 9.0, 9.0, 8.8),
    (1, 610, 9.0, 9.0, 9.0, 9.0, 9.0),
    (2, 501, 7.5, 8.0, 7.0, 7.5, 7.5),
    (3, 502, 8.0, 7.5, 8.5, 8.0, 8.0)`,
];

export const INTERVIEW_20252_EMPTY: SqlDatasetDefinition = {
  id: 'interview-20252-empty',
  name: 'GK 20252 Đề 1 — Applicant/Interview (Schema trống)',
  description: 'Schema trống Applicant/Result/Interview của GK 20252.',
  isTestFixture: false,
  seedStatements: [],
};

export const INTERVIEW_20252_SYNTHETIC: SqlDatasetDefinition = {
  id: 'interview-20252-synthetic',
  name: 'GK 20252 Đề 1 — Applicant/Interview (Dữ liệu mô phỏng Synthetic)',
  description: 'Dữ liệu mô phỏng (Synthetic) cho đề GK 20252 (Applicant/Result/Interview).',
  isTestFixture: false,
  seedStatements: [...INTERVIEW_20252_CREATE_TABLES, ...INTERVIEW_20252_SEED],
};

// ── 5. GK 20252 Đề 2 — Learner / TakePart / TestEvent (Synthetic) ─────────────
const TESTEVENT_20252_CREATE_TABLES: string[] = [
  `CREATE TABLE Learner (
    LearnerID INT NOT NULL,
    FullName VARCHAR(40) NOT NULL,
    Gender VARCHAR(8) NOT NULL,
    DoB DATE NOT NULL,
    Email VARCHAR(50) NOT NULL,
    Organization VARCHAR(40) NOT NULL,
    CONSTRAINT pk_lrn PRIMARY KEY (LearnerID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE TestEvent (
    EventID INT NOT NULL,
    Batch INT NOT NULL,
    TestDate DATE NOT NULL,
    Location VARCHAR(40) NOT NULL,
    CONSTRAINT pk_tev PRIMARY KEY (EventID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE TakePart (
    LearnerID INT NOT NULL,
    EventID INT NOT NULL,
    WordSkill DECIMAL(3,1) NOT NULL,
    ExcelSkill DECIMAL(3,1) NOT NULL,
    Presentation DECIMAL(3,1) NOT NULL,
    OnlineCollab DECIMAL(3,1) NOT NULL,
    OverallScore DECIMAL(3,1) NULL,
    CONSTRAINT pk_tp PRIMARY KEY (LearnerID, EventID),
    CONSTRAINT fk_tp_lrn FOREIGN KEY (LearnerID) REFERENCES Learner(LearnerID),
    CONSTRAINT fk_tp_tev FOREIGN KEY (EventID) REFERENCES TestEvent(EventID)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const TESTEVENT_20252_SEED: string[] = [
  `INSERT INTO Learner VALUES
    (1, 'Trần Thu Thảo', 'Female', '2005-03-20', 'thao@edu.vn', 'HUST'),
    (2, 'Hoàng Minh Đức', 'Male', '2005-10-12', 'duc@edu.vn', 'HUST'),
    (3, 'Nguyễn Hải Yến', 'Female', '2004-06-08', 'yen@edu.vn', 'NEU')`,

  `INSERT INTO TestEvent VALUES
    (271, 14, '2025-03-15', 'Lab 1'),
    (272, 11, '2025-02-10', 'Lab 2'),
    (275, 15, '2025-05-20', 'Lab 3')`,

  `INSERT INTO TakePart VALUES
    (1, 271, 8.5, 8.0, 9.0, 8.5, 8.5),
    (1, 272, 8.0, 8.5, 8.5, 9.0, 8.5),
    (1, 275, 9.0, 9.0, 9.0, 9.0, 9.0),
    (2, 271, 7.5, 7.0, 8.0, 7.5, 7.5),
    (3, 272, 8.0, 8.0, 7.5, 8.5, 8.0)`,
];

export const TESTEVENT_20252_EMPTY: SqlDatasetDefinition = {
  id: 'testevent-20252-empty',
  name: 'GK 20252 Đề 2 — Learner/TestEvent (Schema trống)',
  description: 'Schema trống Learner/TakePart/TestEvent của GK 20252.',
  isTestFixture: false,
  seedStatements: [],
};

export const TESTEVENT_20252_SYNTHETIC: SqlDatasetDefinition = {
  id: 'testevent-20252-synthetic',
  name: 'GK 20252 Đề 2 — Learner/TestEvent (Dữ liệu mô phỏng Synthetic)',
  description: 'Dữ liệu mô phỏng (Synthetic) cho đề GK 20252 (Learner/TakePart/TestEvent).',
  isTestFixture: false,
  seedStatements: [...TESTEVENT_20252_CREATE_TABLES, ...TESTEVENT_20252_SEED],
};

export const MIDTERM_EXAMS_DATASETS: SqlDatasetDefinition[] = [
  LMS_20212_EMPTY,
  LMS_20212_SYNTHETIC,
  BOOKSTORE_20212_EMPTY,
  BOOKSTORE_20212_SYNTHETIC,
  ENGLISH_20251_EMPTY,
  ENGLISH_20251_SYNTHETIC,
  INTERVIEW_20252_EMPTY,
  INTERVIEW_20252_SYNTHETIC,
  TESTEVENT_20252_EMPTY,
  TESTEVENT_20252_SYNTHETIC,
];

export const MIDTERM_EXAMS_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [LMS_20212_EMPTY.id]: LMS_20212_EMPTY,
  [LMS_20212_SYNTHETIC.id]: LMS_20212_SYNTHETIC,
  [BOOKSTORE_20212_EMPTY.id]: BOOKSTORE_20212_EMPTY,
  [BOOKSTORE_20212_SYNTHETIC.id]: BOOKSTORE_20212_SYNTHETIC,
  [ENGLISH_20251_EMPTY.id]: ENGLISH_20251_EMPTY,
  [ENGLISH_20251_SYNTHETIC.id]: ENGLISH_20251_SYNTHETIC,
  [INTERVIEW_20252_EMPTY.id]: INTERVIEW_20252_EMPTY,
  [INTERVIEW_20252_SYNTHETIC.id]: INTERVIEW_20252_SYNTHETIC,
  [TESTEVENT_20252_EMPTY.id]: TESTEVENT_20252_EMPTY,
  [TESTEVENT_20252_SYNTHETIC.id]: TESTEVENT_20252_SYNTHETIC,
};
