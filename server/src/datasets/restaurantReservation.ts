import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

const RR_CREATE_TABLES_NO_CHECK = [
  `CREATE TABLE \`Table\` (
    table_id VARCHAR(10) NOT NULL,
    seating_capacity INT NOT NULL,
    floor INT NOT NULL,
    CONSTRAINT pk_rr_table PRIMARY KEY (table_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Customer (
    customer_id VARCHAR(10) NOT NULL,
    customer_name VARCHAR(100) NOT NULL,
    phone VARCHAR(20) NULL,
    birthday DATE NULL,
    CONSTRAINT pk_rr_customer PRIMARY KEY (customer_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Reservation (
    reservation_id VARCHAR(10) NOT NULL,
    customer_id VARCHAR(10) NOT NULL,
    requested_seats INT NOT NULL,
    reservation_date DATE NOT NULL,
    in_time TIME NOT NULL,
    out_time TIME NOT NULL,
    state VARCHAR(20) NOT NULL,
    CONSTRAINT pk_rr_reservation PRIMARY KEY (reservation_id),
    CONSTRAINT fk_rr_res_customer FOREIGN KEY (customer_id) REFERENCES Customer(customer_id)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE Reservation_table (
    reservation_id VARCHAR(10) NOT NULL,
    table_id VARCHAR(10) NOT NULL,
    CONSTRAINT pk_rr_res_table PRIMARY KEY (reservation_id, table_id),
    CONSTRAINT fk_rr_rt_res FOREIGN KEY (reservation_id) REFERENCES Reservation(reservation_id)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT fk_rr_rt_table FOREIGN KEY (table_id) REFERENCES \`Table\`(table_id)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const RR_SEED_STATEMENTS = [
  `INSERT INTO \`Table\` (table_id, seating_capacity, floor) VALUES
    ('T1', 2, 1),
    ('T2', 4, 1),
    ('T3', 2, 1),
    ('T4', 2, 1),
    ('T5', 4, 1),
    ('T6', 6, 1),
    ('T7', 2, 2),
    ('T8', 6, 2)`,

  `INSERT INTO Customer (customer_id, customer_name, phone, birthday) VALUES
    ('C001', 'Trần Thị Nhung', '0901334987', '2000-05-05'),
    ('C002', 'Phạm Minh Khoa', '0901623459', '1992-07-10'),
    ('C003', 'Hoàng Văn Dũng', '0901989060', '1988-05-22'),
    ('C004', 'Jessica Brown', '0801777666', '1990-02-09'),
    ('C005', 'Michael Johnson', '0801655118', '2002-08-19'),
    ('C006', 'Nguyễn Thị Linh', '0901123452', '1993-05-05')`,

  `INSERT INTO Reservation (reservation_id, customer_id, requested_seats, reservation_date, in_time, out_time, state) VALUES
    ('R001', 'C002', 2, '2025-05-29', '14:00:00', '17:00:00', 'cancelled'),
    ('R002', 'C001', 6, '2025-05-30', '16:30:00', '20:00:00', 'completed'),
    ('R003', 'C003', 3, '2025-05-30', '15:00:00', '19:00:00', 'no-show'),
    ('R004', 'C005', 10, '2025-06-10', '19:00:00', '21:30:00', 'booked'),
    ('R005', 'C004', 4, '2025-06-11', '16:30:00', '19:30:00', 'booked'),
    ('R006', 'C002', 8, '2025-06-11', '16:00:00', '20:00:00', 'booked')`,

  `INSERT INTO Reservation_table (reservation_id, table_id) VALUES
    ('R001', 'T7'),
    ('R002', 'T4'),
    ('R002', 'T5'),
    ('R003', 'T2'),
    ('R004', 'T3'),
    ('R004', 'T4'),
    ('R004', 'T6'),
    ('R005', 'T8'),
    ('R006', 'T5'),
    ('R006', 'T6')`,
];

export const RESTAURANT_EMPTY: SqlDatasetDefinition = {
  id: 'restaurant-empty',
  name: 'RestaurantReservationDB (Empty Schema — A.1)',
  description: 'Empty schema for A.1 (create Table, Customer, Reservation, Reservation_table).',
  isTestFixture: false,
  seedStatements: [],
};

export const RESTAURANT_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'restaurant-schema-only',
  name: 'RestaurantReservationDB (Schema Only — A.2)',
  description: '4 tables with PK/FK and 0 rows for A.2 (INSERT sample data).',
  isTestFixture: false,
  seedStatements: [...RR_CREATE_TABLES_NO_CHECK],
};

export const RESTAURANT_SEEDED_NO_CHECK: SqlDatasetDefinition = {
  id: 'restaurant-seeded-no-check',
  name: 'RestaurantReservationDB (No CHECK state — B.1)',
  description: '4 tables + 30 original rows from CK 20242 without CHECK on state.',
  isTestFixture: false,
  seedStatements: [...RR_CREATE_TABLES_NO_CHECK, ...RR_SEED_STATEMENTS],
};

export const RESTAURANT_FULL: SqlDatasetDefinition = {
  id: 'restaurant-full',
  name: 'RestaurantReservationDB (Full Original Data — CK 20242)',
  description: '4 tables + 30 original rows from CK 20242 (8 tables, 6 customers, 6 reservations, 10 allocations).',
  isTestFixture: false,
  seedStatements: [
    ...RR_CREATE_TABLES_NO_CHECK,
    `ALTER TABLE Reservation ADD CONSTRAINT chk_rr_state CHECK (state IN ('booked', 'checked-in', 'completed', 'cancelled', 'no-show'))`,
    ...RR_SEED_STATEMENTS,
  ],
};

export const RESTAURANT_GRADE_EDGE_V1: SqlDatasetDefinition = {
  id: 'restaurant-grade-edge-v1',
  name: 'RestaurantReservationDB (Edge Cases: Overlap, Multi-floor, 30%, 6 months)',
  description: 'Extended grading dataset for RestaurantReservationDB.',
  isTestFixture: true,
  seedStatements: [
    ...RR_CREATE_TABLES_NO_CHECK,
    `INSERT INTO \`Table\` (table_id, seating_capacity, floor) VALUES
      ('T1', 2, 1),
      ('T2', 4, 1),
      ('T3', 6, 1),
      ('T4', 4, 2),
      ('T5', 6, 2)`,
    `INSERT INTO Customer (customer_id, customer_name, phone, birthday) VALUES
      ('C001', 'Trần Thị Nhung', '0901334987', '2000-06-15'),
      ('C002', 'Phạm Minh Khoa', '0901623459', '1992-06-25'),
      ('C003', 'Hoàng Văn Dũng', '0901989060', '1988-06-05'),
      ('C004', 'Jessica Brown', '0801777666', '1990-02-09'),
      ('C005', 'Nguyễn Thị Linh', '0901123452', '1993-07-01'),
      ('C006', 'Lê Minh Tuấn', '0909888777', '1995-06-15')`,
    `INSERT INTO Reservation (reservation_id, customer_id, requested_seats, reservation_date, in_time, out_time, state) VALUES
      ('R001', 'C001', 4, '2025-06-10', '18:00:00', '20:00:00', 'booked'),
      ('R002', 'C002', 4, '2025-06-10', '12:00:00', '14:00:00', 'completed'),
      ('R003', 'C002', 5, '2025-05-01', '18:00:00', '20:00:00', 'completed'),
      ('R004', 'C003', 3, '2024-10-01', '18:00:00', '20:00:00', 'completed'),
      ('R005', 'C004', 4, '2025-06-12', '18:00:00', '20:00:00', 'cancelled'),
      ('R006', 'C001', 4, '2025-05-15', '18:00:00', '20:00:00', 'completed')`,
    `INSERT INTO Reservation_table (reservation_id, table_id) VALUES
      ('R001', 'T1'),
      ('R001', 'T4'),
      ('R002', 'T3'),
      ('R003', 'T3'),
      ('R004', 'T2'),
      ('R005', 'T5'),
      ('R006', 'T2')`,
  ],
};

export const RESTAURANT_DATASETS: SqlDatasetDefinition[] = [
  RESTAURANT_EMPTY,
  RESTAURANT_SCHEMA_ONLY,
  RESTAURANT_SEEDED_NO_CHECK,
  RESTAURANT_FULL,
];

export const RESTAURANT_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [RESTAURANT_EMPTY.id]: RESTAURANT_EMPTY,
  [RESTAURANT_SCHEMA_ONLY.id]: RESTAURANT_SCHEMA_ONLY,
  [RESTAURANT_SEEDED_NO_CHECK.id]: RESTAURANT_SEEDED_NO_CHECK,
  [RESTAURANT_FULL.id]: RESTAURANT_FULL,
  [RESTAURANT_GRADE_EDGE_V1.id]: RESTAURANT_GRADE_EDGE_V1,
};
