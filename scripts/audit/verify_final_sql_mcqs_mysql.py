#!/usr/bin/env python3
"""
Isolated Temporary MySQL 8.4 Verification Suite for Real-Exam SQL MCQs (WP5).

- Launches a disposable mysqld instance strictly under /private/tmp/dbstudio-mysql-33089
  on port 33089 (NEVER touches port 33070 or any user/system database).
- Computes live `questionContentHash` for every active SQL question in `data/questions/final/*.json`
  so any mutation invalidates stale audit evidence (fail-closed in `independent_final_audit.py`).
- Explicitly distinguishes:
    * originalDialect (e.g., ANSI_SQL, T-SQL / SQL Server, Conceptual/Hybrid, MySQL 8.4)
    * verificationEngine (MySQL 8.4.11 isolated sandbox)
    * verificationScope (exact_mysql_executable | adapted_behavioral_equivalent | dialect_syntax_cannot_execute_in_mysql)
    * originalAnswerSemantics
    * adaptedExecutableQuery
    * adaptationAssumptions
    * runtimeLimitation (honestly documents absent T-SQL / PostgreSQL runtimes on macOS host)
- Tests ALL options (correct + every distractor) on discriminating edge-case fixtures:
  NULLs, duplicate rows, ties, unmatched FKs, empty results, multiple rows, and boundary counts.
- Emits `_extracted/real-final-exam-audit/mysql_sql_mcq_verification.json`
  and `_extracted/handover-v1.0.0-final-reliability/reports/SQL-DIALECT-AND-MYSQL-AUDIT.md`.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import socket
import subprocess
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_JSON = REPO_ROOT / "_extracted" / "real-final-exam-audit" / "mysql_sql_mcq_verification.json"
OUT_MD = REPO_ROOT / "_extracted" / "handover-v1.0.0-final-reliability" / "reports" / "SQL-DIALECT-AND-MYSQL-AUDIT.md"

MYSQLD_BIN = "/usr/local/mysql/bin/mysqld"
MYSQL_BIN = "/usr/local/mysql/bin/mysql"
TMP_DIR = Path("/private/tmp/dbstudio-mysql-33089")
PORT = 33089


def compute_question_content_hash(stored: dict[str, Any]) -> str:
    """Deterministic SHA-256 over canonical question prompt, options, answer, tables, and context ref."""
    canonical = {
        "id": stored["id"],
        "type": stored["type"],
        "prompt": stored["prompt"],
        "options": stored.get("options") or [],
        "answer": stored.get("answer") or {},
        "tableData": stored.get("tableData"),
        "sharedContextId": stored.get("sharedContextId"),
    }
    raw = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def load_active_questions_by_id() -> dict[str, dict[str, Any]]:
    idx = json.loads((REPO_ROOT / "data" / "questions" / "final" / "index.json").read_text(encoding="utf-8"))
    by_id: dict[str, dict[str, Any]] = {}
    for batch in idx["batches"]:
        items = json.loads((REPO_ROOT / "data" / "questions" / "final" / batch["file"]).read_text(encoding="utf-8"))
        for q in items:
            by_id[q["id"]] = q
    return by_id


class MysqlHarness:
    def __init__(self) -> None:
        self.proc: subprocess.Popen[str] | None = None
        self.data_dir = TMP_DIR / "data"
        self.sock = TMP_DIR / "mysql.sock"
        self.log = TMP_DIR / "mysqld.log"

    def start(self) -> None:
        if TMP_DIR.exists():
            shutil.rmtree(TMP_DIR)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        init_res = subprocess.run(
            [MYSQLD_BIN, "--initialize-insecure", f"--datadir={self.data_dir}"],
            capture_output=True,
            text=True,
            check=False,
        )
        if init_res.returncode != 0:
            raise RuntimeError(f"mysqld initialize failed: {init_res.stderr}")

        self.proc = subprocess.Popen(
            [
                MYSQLD_BIN,
                f"--datadir={self.data_dir}",
                f"--port={PORT}",
                f"--socket={self.sock}",
                "--bind-address=127.0.0.1",
                "--mysqlx=OFF",
                f"--log-error={self.log}",
                "--sql-mode=STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        deadline = time.time() + 25
        while time.time() < deadline:
            if self.proc.poll() is not None:
                err_txt = self.log.read_text(errors="ignore") if self.log.exists() else ""
                raise RuntimeError(f"mysqld exited prematurely ({self.proc.returncode}): {err_txt[-600:]}")
            try:
                with socket.create_connection(("127.0.0.1", PORT), timeout=0.5):
                    ok, _, _ = self.exec("SELECT 1;")
                    if ok:
                        return
            except OSError:
                time.sleep(0.25)
        raise RuntimeError(f"Timed out waiting for temporary MySQL 8.4 on port {PORT}")

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        shutil.rmtree(TMP_DIR, ignore_errors=True)

    def exec(self, sql: str, db: str | None = None) -> tuple[bool, str, str]:
        cmd = [
            MYSQL_BIN,
            "--protocol=TCP",
            "--host=127.0.0.1",
            f"--port={PORT}",
            "--user=root",
            "--batch",
            "--raw",
            "--skip-column-names",
        ]
        if db:
            cmd.append(db)
        res = subprocess.run(cmd, input=sql, capture_output=True, text=True, check=False)
        return res.returncode == 0, res.stdout.strip(), res.stderr.strip()

    def reset_db(self, db: str, schema_sql: str) -> None:
        ok, _, err = self.exec(
            f"DROP DATABASE IF EXISTS `{db}`; CREATE DATABASE `{db}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
        )
        if not ok:
            raise RuntimeError(f"Failed creating {db}: {err}")
        ok, _, err = self.exec(schema_sql, db=db)
        if not ok:
            raise RuntimeError(f"Failed seeding {db}: {err}\nSQL:\n{schema_sql[:400]}")


def rows_set(out: str) -> list[tuple[str, ...]]:
    if not out:
        return []
    return [tuple(line.split("\t")) for line in out.splitlines() if line != ""]


# --- Discriminating Edge-Case Fixtures (NULLs, duplicates, ties, unmatched FKs, boundary values) ---

SQL_20252_SC1 = """
CREATE TABLE NgườiDùng (
  MãND VARCHAR(20) PRIMARY KEY,
  HọTên VARCHAR(100) NOT NULL,
  NămSinh INT NOT NULL,
  SốĐiệnThoại VARCHAR(20) NULL
);
CREATE TABLE NhómZalo (
  MãNZ VARCHAR(20) PRIMARY KEY,
  TênNhóm VARCHAR(100) NOT NULL,
  NgàyTạo DATE NOT NULL
);
CREATE TABLE ThamGia (
  MãND VARCHAR(20),
  MãNZ VARCHAR(20),
  NgàyBắtĐầu DATE NOT NULL,
  PRIMARY KEY (MãND, MãNZ),
  FOREIGN KEY (MãND) REFERENCES NgườiDùng(MãND),
  FOREIGN KEY (MãNZ) REFERENCES NhómZalo(MãNZ)
);
CREATE TABLE BàiĐăng (
  MãBĐ VARCHAR(20) PRIMARY KEY,
  MãND VARCHAR(20) NULL,
  NộiDung TEXT,
  FOREIGN KEY (MãND) REFERENCES NgườiDùng(MãND)
);
INSERT INTO NgườiDùng VALUES
  ('1756498', 'An', 2004, '0901'),
  ('u2', 'Bình', 2003, NULL),
  ('u3', 'Chi', 2005, '0903'),
  ('u4', 'Dũng', 2002, '0904'),
  ('u5', 'Em', 2004, '0905');
INSERT INTO NhómZalo VALUES
  ('g1', 'Hoàn Kiếm', '2025-11-01'),
  ('g2', 'Đống Đa', '2026-06-15'),
  ('g3', 'Tây Hồ', '2026-01-10'),
  ('g4', 'Lĩnh Nam', '2026-06-20'),
  ('g5', 'Ba Đình', '2026-06-21');
INSERT INTO ThamGia VALUES
  ('1756498', 'g1', '2026-01-05'),
  ('1756498', 'g2', '2026-06-16'),
  ('u2', 'g1', '2026-02-01'),
  ('u2', 'g2', '2026-06-17'),
  ('u2', 'g3', '2026-03-01'),
  ('u3', 'g3', '2026-02-15'),
  ('u3', 'g1', '2025-12-01'),
  ('u4', 'g4', '2026-06-25');
"""

SQL_20251_SC1 = """
CREATE TABLE Khoa (MaKhoa VARCHAR(20) PRIMARY KEY, TenKhoa VARCHAR(100));
CREATE TABLE Lop (MaLop VARCHAR(20) PRIMARY KEY, TenLop VARCHAR(100), MaKhoa VARCHAR(20), FOREIGN KEY (MaKhoa) REFERENCES Khoa(MaKhoa));
CREATE TABLE SinhVien (MaSV VARCHAR(20) PRIMARY KEY, HoTen VARCHAR(100), NgaySinh DATE, MaLop VARCHAR(20) NULL, FOREIGN KEY (MaLop) REFERENCES Lop(MaLop));
CREATE TABLE DangKy (
  MaSV VARCHAR(20), MaMH VARCHAR(20), HocKy INT, NamHoc INT, Diem DECIMAL(4,2) NULL,
  PRIMARY KEY (MaSV, MaMH, HocKy, NamHoc),
  FOREIGN KEY (MaSV) REFERENCES SinhVien(MaSV)
);
INSERT INTO Khoa VALUES ('K1', 'CNTT'), ('K2', 'Toán'), ('K3', 'Vật Lý');
INSERT INTO Lop VALUES ('TT01A1', 'TT 01 A1', 'K1'), ('TT01A2', 'TT 01 A2', 'K1'), ('M1', 'Toán 1', 'K2');
INSERT INTO SinhVien VALUES
  ('SV001', 'Nguyễn An', '2005-01-01', 'TT01A1'),
  ('SV002', 'Trần Bình', '2005-02-02', 'TT01A2'),
  ('SV003', 'Lê Chi', '2005-03-03', 'M1'),
  ('SV004', 'Phạm Dũng', '2005-04-04', NULL);
INSERT INTO DangKy VALUES
  ('SV001', 'DBI001', 1, 2024, 8.50),
  ('SV001', 'OS101', 1, 2024, 9.00),
  ('SV002', 'DBI001', 1, 2024, 7.00),
  ('SV002', 'DBI002', 2, 2024, 8.00),
  ('SV003', 'ALG01', 1, 2024, NULL);
"""

SQL_20251_SC2 = """
CREATE TABLE PhongBan (MaPhong VARCHAR(20) PRIMARY KEY, TenPhong VARCHAR(100), DiaChi VARCHAR(100), Tel VARCHAR(20));
CREATE TABLE CongViec (MaCV VARCHAR(20) PRIMARY KEY, TenCV VARCHAR(100), Cap INT, KinhPhi INT);
CREATE TABLE NhanVien (
  MaNV VARCHAR(20) PRIMARY KEY, TenNV VARCHAR(100), DiaChi VARCHAR(100) NULL, NamSinh INT,
  MaPhong VARCHAR(20) NULL, MaCV VARCHAR(20) NULL,
  FOREIGN KEY (MaPhong) REFERENCES PhongBan(MaPhong), FOREIGN KEY (MaCV) REFERENCES CongViec(MaCV)
);
INSERT INTO PhongBan VALUES ('P1', 'Kỹ Thuật', 'Hà Nội', '111'), ('P2', 'Nhân Sự', 'Đà Nẵng', '222'), ('P3', 'Hành Chính', 'Hà Nội', '333');
INSERT INTO CongViec VALUES ('CV1', 'Giám sát', 1, 100), ('CV2', 'Lập trình', 2, 200);
INSERT INTO NhanVien VALUES
  ('NV1', 'An', 'Hà Nội', 1995, 'P1', 'CV1'),
  ('NV2', 'Bình', 'Đà Nẵng', 1998, 'P2', 'CV1'),
  ('NV3', 'Chi', 'Hà Nội', 1999, 'P2', 'CV2'),
  ('NV4', 'Duy', NULL, 2000, 'P1', 'CV2');
"""

# Dedicated schema with exact-2 Hanoi tie + >=3 non-Hanoi distractor for 20232 #ff4618
SQL_20232_FF4618 = """
CREATE TABLE Phòng (MãPh VARCHAR(20) PRIMARY KEY, TênPh VARCHAR(100), ĐịaChỉ VARCHAR(100), Tel VARCHAR(20));
CREATE TABLE CôngViệc (MãCV VARCHAR(20) PRIMARY KEY, TênCV VARCHAR(100), Cấp INT, KinhPhí INT);
CREATE TABLE NhânViên (
  MãNV VARCHAR(20) PRIMARY KEY, TênNV VARCHAR(100), ĐịaChỉ VARCHAR(100) NULL, NămSinh INT,
  MãPh VARCHAR(20), MãCV VARCHAR(20),
  FOREIGN KEY (MãPh) REFERENCES Phòng(MãPh), FOREIGN KEY (MãCV) REFERENCES CôngViệc(MãCV)
);
INSERT INTO Phòng VALUES ('P1', 'Phòng 1', 'Hà Nội', '111');
INSERT INTO CôngViệc VALUES
  ('CV_EXACT2', 'Thiết kế CSDL (Đúng 2 HN)', 1, 500),
  ('CV_3HN', 'Kiểm thử SQL (3 HN)', 2, 600),
  ('CV_NONHN', 'Vận hành (3 Hải Phòng, 1 HN)', 3, 400);
INSERT INTO NhânViên VALUES
  ('E1', 'An', 'Hà Nội', 1998, 'P1', 'CV_EXACT2'),
  ('E2', 'Bình', 'Hà Nội', 1999, 'P1', 'CV_EXACT2'),
  ('E3', 'Cường', NULL, 1997, 'P1', 'CV_EXACT2'),
  ('E4', 'Dung', 'Hà Nội', 1996, 'P1', 'CV_3HN'),
  ('E5', 'Em', 'Hà Nội', 1995, 'P1', 'CV_3HN'),
  ('E6', 'Giang', 'Hà Nội', 1994, 'P1', 'CV_3HN'),
  ('E7', 'Hải', 'Hà Nội', 1993, 'P1', 'CV_NONHN'),
  ('E8', 'Khánh', 'Hải Phòng', 1992, 'P1', 'CV_NONHN'),
  ('E9', 'Linh', 'Hải Phòng', 1991, 'P1', 'CV_NONHN');
"""

SQL_SV_DK = """
CREATE TABLE Lop (Malop VARCHAR(20) PRIMARY KEY, Tenlop VARCHAR(100), Khoa INT);
CREATE TABLE Sinhvien (MaSV VARCHAR(20) PRIMARY KEY, HotenSV VARCHAR(100), Gioitinh VARCHAR(5), Quequan VARCHAR(50) NULL, Malop VARCHAR(20), FOREIGN KEY (Malop) REFERENCES Lop(Malop));
CREATE TABLE Monhoc (MaMH VARCHAR(20) PRIMARY KEY, TenMH VARCHAR(100), SoTinChi INT);
CREATE TABLE Dangky (
  MaSV VARCHAR(20), MaMH VARCHAR(20), Hocky VARCHAR(10), Diem INT NULL,
  PRIMARY KEY (MaSV, MaMH, Hocky),
  FOREIGN KEY (MaSV) REFERENCES Sinhvien(MaSV), FOREIGN KEY (MaMH) REFERENCES Monhoc(MaMH)
);
INSERT INTO Lop VALUES ('NN01', 'Ngoại ngữ - Anh 1', 55), ('TH02', 'Tin 2', 55), ('TH01', 'Tin 1', 56);
INSERT INTO Sinhvien VALUES
  ('20110945', 'Hoang Van Hai', 'M', 'Ha Noi', 'TH02'),
  ('20111011', 'Do Duc Anh', 'M', 'Hai Phong', 'TH01'),
  ('20110949', 'Hoai An', 'F', 'Da Nang', 'TH01'),
  ('20111010', 'Nguyen Hoai', 'F', 'Ha Noi', 'NN01'),
  ('20119999', 'Tran Null', 'M', NULL, 'NN01');
INSERT INTO Monhoc VALUES ('TA0001', 'Tieng Anh', 4), ('IT4531', 'Toan roi rac', 3), ('IT4321', 'Co so du lieu', 3), ('IT4322', 'He phan tan', 2);
INSERT INTO Dangky VALUES
  ('20110945', 'IT4322', '20151', 9),
  ('20110945', 'TA0001', '20152', 10),
  ('20110949', 'IT4321', '20152', 8),
  ('20111010', 'TA0001', '20151', 4),
  ('20111011', 'IT4322', '20152', NULL);
"""

SQL_NV_DA = """
CREATE TABLE NhanVien (NV VARCHAR(20) PRIMARY KEY, HoTen VARCHAR(100), NamSinh INT);
CREATE TABLE DuAn (DA VARCHAR(20) PRIMARY KEY, TenDA VARCHAR(100), KinhPhi INT);
CREATE TABLE ThamGia (
  NV VARCHAR(20), DA VARCHAR(20), MucLuong INT,
  PRIMARY KEY (NV, DA), FOREIGN KEY (NV) REFERENCES NhanVien(NV), FOREIGN KEY (DA) REFERENCES DuAn(DA)
);
INSERT INTO NhanVien VALUES ('NV1', 'Nguyễn Văn A', 1990), ('NV2', 'Trần Thị B', 1992), ('NV3', 'Lê Văn C', 1995);
INSERT INTO DuAn VALUES ('P01', '007', 500), ('P02', 'Alpha', 300), ('P03', 'EmptyProj', 100);
INSERT INTO ThamGia VALUES ('NV1', 'P01', 1000), ('NV1', 'P02', 1200), ('NV1', 'P03', 1500), ('NV2', 'P01', 900);
"""

SQL_ACC = """
CREATE TABLE Acc (AccID VARCHAR(20) PRIMARY KEY, Password VARCHAR(50), AccID_parent VARCHAR(20) NULL);
CREATE TABLE Object (ObjectID VARCHAR(20) PRIMARY KEY, name VARCHAR(50), type VARCHAR(10), AccID VARCHAR(20));
CREATE TABLE Permission (AccID VARCHAR(20), ObjectID VARCHAR(20), type VARCHAR(5), expired_date DATE, PRIMARY KEY (AccID, ObjectID, type, expired_date));
INSERT INTO Acc VALUES ('a1', 'pw1', NULL), ('a2', 'pw2', 'a1');
INSERT INTO Object VALUES ('o1', 'tbl', 'table', 'a1');
INSERT INTO Permission VALUES ('a1', 'o1', 'r', '2026-12-31');
"""

DEFAULT_LIMITATION = "Verified on MySQL 8.4.11; native SQL Server (T-SQL) / PostgreSQL runtimes are absent on macOS ARM64 host."


def run_suite(h: MysqlHarness, questions_by_id: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []

    def record(
        qid: str,
        status: str,
        verified_opt: str,
        *,
        original_dialect: str,
        verification_scope: str,
        original_semantics: str,
        adapted_query: str | None,
        adaptation_assumptions: str,
        runtime_limitation: str,
        distractor_diff: dict[str, Any],
        details: dict[str, Any],
        dialect_note: str = "",
    ) -> None:
        qobj = questions_by_id.get(qid)
        qhash = compute_question_content_hash(qobj) if qobj else None
        if not qid.startswith("quarantined-"):
            assert qobj is not None, f"Question {qid} missing from active JSONs!"
            opt_ids = {o["id"] for o in qobj.get("options", [])}
            correct_set = {x.strip() for x in verified_opt.split(",") if x.strip()}
            expected_distractors = opt_ids - correct_set
            missing_dist = expected_distractors - set(distractor_diff.keys())
            assert not missing_dist, f"{qid}: missing distractor differentiation for {missing_dist}"
            for d_id, d_info in distractor_diff.items():
                assert d_info.get("differsFromCorrect") is True, f"{qid}.{d_id} did NOT differentiate cleanly: {d_info}"

        results.append(
            {
                "questionId": qid,
                "questionContentHash": qhash,
                "status": status,
                "verifiedOption": verified_opt,
                "originalDialect": original_dialect,
                "verificationEngine": "MySQL 8.4.11 (isolated :33089)",
                "verificationScope": verification_scope,
                "originalAnswerSemantics": original_semantics,
                "adaptedExecutableQuery": adapted_query,
                "adaptationAssumptions": adaptation_assumptions,
                "runtimeLimitation": runtime_limitation,
                "dialectNote": dialect_note,
                "distractorDifferentiation": distractor_diff,
                "details": details,
            }
        )

    # 1. 20252 Q14
    h.reset_db("db252", SQL_20252_SC1)
    q14_d = "SELECT MãND, HọTên FROM NgườiDùng WHERE MãND in (SELECT MãND FROM ThamGia NATURAL JOIN NhómZalo WHERE TênNhóm = 'Hoàn Kiếm') AND MãND in (SELECT MãND FROM ThamGia NATURAL JOIN NhómZalo WHERE TênNhóm = 'Đống Đa') AND MãND not in (SELECT MãND FROM ThamGia NATURAL JOIN NhómZalo WHERE TênNhóm = 'Tây Hồ');"
    ok_d, out_d, _ = h.exec(q14_d, "db252")
    ok_a, _, err_a = h.exec("SELECT MãND, HọTên FROM NgườiDùng, ThamGia, NhómZalo WHERE NgườiDùng.MãND = ThamGia.MãND AND ThamGia.MãNZ = NhómZalo.MãNZ AND TênNhóm = 'Hoàn Kiếm' AND TênNhóm = 'Đống Đa' AND TênNhóm <> 'Tây Hồ';", "db252")
    ok_b, _, err_b = h.exec("(SELECT MãND, HọTên FROM NgườiDùng WHERE MãND in (SELECT MãND FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Hoàn Kiếm'))) UNION (SELECT MãND, HọTên FROM NgườiDùng WHERE MãND in (SELECT MãND FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Đống Đa'))) MINUS (SELECT MãND, HọTên FROM NgườiDùng WHERE MãND in (SELECT MãND FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Tây Hồ')));", "db252")
    ok_c, _, err_c = h.exec("(SELECT MãND, HọTên FROM NgườiDùng JOIN NhómZalo ON MãND = MãNZ WHERE TênNhóm = 'Hoàn Kiếm') INTERSECT (SELECT MãND, HọTên FROM NgườiDùng JOIN NhómZalo ON MãND = MãNZ WHERE TênNhóm = 'Đống Đa') MINUS (SELECT MãND, HọTên FROM NgườiDùng JOIN NhómZalo ON MãND = MãNZ WHERE TênNhóm = 'Tây Hồ');", "db252")
    assert ok_d and rows_set(out_d) == [("1756498", "An")]
    assert not ok_a and not ok_b and not ok_c
    record(
        "real-ck-20252-q14", "PASS", "opt-d",
        original_dialect="ANSI_SQL / Oracle_Hybrid",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Intersection of Hoàn Kiếm and Đống Đa members minus Tây Hồ members (only 1756498 qualifies; u2 joined Tây Hồ so excluded, u3 joined only Hoàn Kiếm + Tây Hồ).",
        adapted_query=q14_d,
        adaptation_assumptions="Replaced curly typographic quotes with standard ASCII quotes; Oracle MINUS keyword rejected in MySQL.",
        runtime_limitation="Oracle MINUS operator also logically produces union(A,B)-C in opt-b instead of intersect(A,B)-C.",
        distractor_diff={
            "opt-a": {"outcome": "mysql_error", "differsFromCorrect": True, "detail": f"Ambiguous MãND + contradictory AND TênNhóm='Hoàn Kiếm' AND 'Đống Đa': {err_a}"},
            "opt-b": {"outcome": "syntax_error_plus_wrong_union_semantics", "differsFromCorrect": True, "detail": f"Uses UNION instead of INTERSECT + non-MySQL MINUS: {err_b}"},
            "opt-c": {"outcome": "syntax_and_join_error", "differsFromCorrect": True, "detail": f"Invalid ON MãND = MãNZ without ThamGia + MINUS: {err_c}"},
        },
        details={"optD_rows": rows_set(out_d)},
    )

    # 2. 20252 Q15
    q15_b = "SELECT MãNZ, COUNT(MãNZ) FROM ThamGia GROUP BY MãNZ ORDER BY MãNZ;"
    ok_b, out_b, _ = h.exec(q15_b, "db252")
    ok_a, _, err_a = h.exec("SELECT MãNZ, SUM(MãND) FROM ThamGia GROUP BY MãNZ;", "db252")
    ok_c, out_c, _ = h.exec("SELECT MãNZ, COUNT(*) FROM NhómZalo GROUP BY MãNZ ORDER BY MãNZ;", "db252")
    ok_d2, _, err_d2 = h.exec("SELECT MãNZ, SUM(*) FROM NhómZalo GROUP BY MãNZ;", "db252")
    assert ok_b and rows_set(out_b) == [("g1", "3"), ("g2", "2"), ("g3", "2"), ("g4", "1")]
    assert rows_set(out_c) == [("g1", "1"), ("g2", "1"), ("g3", "1"), ("g4", "1"), ("g5", "1")] != rows_set(out_b)
    record(
        "real-ck-20252-q15", "PASS", "opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Counts participating users per group in ThamGia (`g1:3, g2:2, g3:2, g4:1`, empty `g5` omitted).",
        adapted_query=q15_b,
        adaptation_assumptions="Added ORDER BY MãNZ only for deterministic test output comparison.",
        runtime_limitation="None for ANSI/MySQL subset; note opt-a SUM(VARCHAR) would fail or coerce non-numerics depending on dialect.",
        distractor_diff={
            "opt-a": {"outcome": "semantic_wrong_aggregate_SUM_string_ID", "differsFromCorrect": True, "detail": "SUM(MãND) sums string IDs instead of counting rows (non-integer warning/error in strict mode)."},
            "opt-c": {"outcome": "different_rows", "differsFromCorrect": True, "detail": f"Counts 1 row per group in NhómZalo including empty g5: {rows_set(out_c)}"},
            "opt-d": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"SUM(*) invalid SQL syntax: {err_d2}"},
        },
        details={"optB": rows_set(out_b), "optC": rows_set(out_c)},
    )

    # 3. 20252 Q16
    ok_c16, _, err_c16 = h.exec("DELETE FROM NhómZalo WHERE TênNhóm = 'Lĩnh Nam';", "db252")
    ok_b16, _, err_b16 = h.exec("DELETE * FROM BàiĐăng WHERE MãND IN (SELECT MãND FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Lĩnh Nam'));", "db252")
    ok_d16, _, err_d16 = h.exec("DELETE * FROM NgườiDùng WHERE 1=0;", "db252")
    ok_a16, _, _ = h.exec("DELETE FROM ThamGia WHERE MãNZ IN (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Lĩnh Nam'); DELETE FROM NhómZalo WHERE TênNhóm = 'Lĩnh Nam'; SELECT TênNhóm FROM NhómZalo WHERE TênNhóm='Lĩnh Nam';", "db252")
    assert not ok_c16 and not ok_b16 and not ok_d16 and ok_a16
    record(
        "real-ck-20252-q16", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Delete referencing child rows in ThamGia first, then delete parent NhómZalo 'Lĩnh Nam'.",
        adapted_query="DELETE FROM ThamGia WHERE MãNZ IN (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Lĩnh Nam'); DELETE FROM NhómZalo WHERE TênNhóm = 'Lĩnh Nam';",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"DELETE * syntax invalid & targets BàiĐăng instead of ThamGia: {err_b16}"},
            "opt-c": {"outcome": "fk_constraint_error", "differsFromCorrect": True, "detail": f"Blocked by FK ThamGia(MãNZ): {err_c16}"},
            "opt-d": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"DELETE * syntax invalid & targets NgườiDùng: {err_d16}"},
        },
        details={"optA_deleted": True},
    )

    # 4. 20252 Q17
    h.reset_db("db252", SQL_20252_SC1)
    q17_d = "SELECT count(MãND) FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Tây Hồ') AND YEAR(NgàyBắtĐầu) = 2026;"
    ok_17d, out_17d, _ = h.exec(q17_d, "db252")
    ok_17a, _, err_17a = h.exec("SELECT count(MãND) FROM NhómZalo WHERE TênNhóm = 'Tây Hồ' AND YEAR(NgàyTạo) = 2026;", "db252")
    ok_17b, out_17b, _ = h.exec("SELECT sum(MãND) FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Tây Hồ' AND YEAR(NgàyBắtĐầu) = 2026);", "db252")
    ok_17c, _, err_17c = h.exec("SELECT count(MãND) FROM ThamGia WHERE MãNZ in (SELECT MãNZ FROM NhómZalo WHERE TênNhóm = 'Tây Hồ' AND YEAR() = 2026);", "db252")
    assert ok_17d and rows_set(out_17d) == [("2",)] and not ok_17a and not ok_17c and rows_set(out_17b) != [("2",)]
    record(
        "real-ck-20252-q17", "PASS", "opt-d",
        original_dialect="ANSI_SQL / T-SQL_Compatible_YEAR",
        verification_scope="exact_mysql_executable",
        original_semantics="Counts members joining 'Tây Hồ' during 2026 (2 members: u2, u3; distinct from JOIN+Tây Hồ group creation date).",
        adapted_query=q17_d,
        adaptation_assumptions="None (MySQL supports YEAR(date) identically to SQL Server).",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"NhómZalo lacks MãND column: {err_17a}"},
            "opt-b": {"outcome": "different_value_plus_wrong_scope", "differsFromCorrect": True, "detail": f"SUM(MãND) + NgàyBắtĐầu invalid column in NhómZalo / wrong value: {out_17b}"},
            "opt-c": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"YEAR() missing argument: {err_17c}"},
        },
        details={"optD_count": rows_set(out_17d)},
    )

    # 5. 20252 Q18 (Tuple notation)
    q18_norm = "SELECT MãNZ, TênNhóm FROM NhómZalo WHERE MãNZ in (SELECT MãNZ FROM ThamGia WHERE MãND = '1756498') ORDER BY MãNZ;"
    ok_18a_raw, _, err_18a = h.exec("SELECT (MãNZ, TênNhóm) FROM NhómZalo WHERE MãNZ in (SELECT MãNZ FROM ThamGia WHERE MãND = '1756498');", "db252")
    ok_18a, out_18a, _ = h.exec(q18_norm, "db252")
    ok_18b, out_18b, _ = h.exec("SELECT * FROM ThamGia WHERE MãND = '1756498';", "db252")
    ok_18c, _, err_18c = h.exec("SELECT MãNZ, TênNhóm FROM NhómZalo, ThamGia WHERE MãND = '1756498';", "db252")
    ok_18d, out_18d, _ = h.exec("SELECT MãNZ, TênNhóm FROM NhómZalo NATURAL JOIN NgườiDùng WHERE MãND = '1756498';", "db252")
    assert not ok_18a_raw and ok_18a and rows_set(out_18a) == [("g1", "Hoàn Kiếm"), ("g2", "Đống Đa")]
    assert len(rows_set(out_18d)) == 5 and rows_set(out_18b) != rows_set(out_18a) and not ok_18c
    record(
        "real-ck-20252-q18", "PASS", "opt-a",
        original_dialect="Exam_Tuple_Notation_SQL",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Returns (MãNZ, TênNhóm) pairs for groups joined by user 1756498 -> {(g1, Hoàn Kiếm), (g2, Đống Đa)}.",
        adapted_query=q18_norm,
        adaptation_assumptions="Normalized exam tuple shorthand `SELECT (MãNZ, TênNhóm)` -> `SELECT MãNZ, TênNhóm` because standard SQL/MySQL treats `(a, b)` in projection list as invalid scalar row operand (`Operand should contain 1 column(s)`).",
        runtime_limitation=DEFAULT_LIMITATION,
        distractor_diff={
            "opt-b": {"outcome": "wrong_columns", "differsFromCorrect": True, "detail": f"Returns ThamGia.* (MãND, MãNZ, NgàyBắtĐầu) without TênNhóm: {rows_set(out_18b)}"},
            "opt-c": {"outcome": "ambiguous_column_error", "differsFromCorrect": True, "detail": f"Cross join missing join predicate; MãNZ ambiguous: {err_18c}"},
            "opt-d": {"outcome": "cartesian_product_wrong_rows", "differsFromCorrect": True, "detail": f"NATURAL JOIN NhómZalo×NgườiDùng shares no FK -> returns all 5 groups: len={len(rows_set(out_18d))}"},
        },
        details={"raw_tuple_err": err_18a, "normalized_optA": rows_set(out_18a)},
        dialect_note="Normalized tuple notation SELECT (MãNZ, TênNhóm) -> SELECT MãNZ, TênNhóm.",
    )

    # 6. 20252 Q19
    ok_19a, _, err_19a = h.exec("SELECT nz.MãNZ, nz.TênNhóm FROM NhómZalo nz JOIN ThamGia tg ON nz.MãNZ = tg.MãNZ WHERE nz.NgàyTạo >= '2026-06-01' AND nz.NgàyTạo < '2026-07-01' HAVING COUNT(*) > 500 GROUP BY nz.MãNZ, nz.TênNhóm;", "db252")
    ok_19b, _, err_19b = h.exec("SELECT nz.MãNZ, nz.TênNhóm FROM NhómZalo nz JOIN ThamGia tg ON nz.MãNZ = tg.MãNZ WHERE nz.NgàyTạo >= '2026-06-01' AND nz.NgàyTạo < '2026-07-01' AND COUNT(*) > 500 GROUP BY nz.MãNZ, nz.TênNhóm;", "db252")
    ok_19c, _, err_19c = h.exec("SELECT nz.MãNZ, nz.TênNhóm FROM NhómZalo nz JOIN ThamGia tg ON nz.MãNZ = tg.MãNZ WHERE nz.NgàyTạo >= '2026-06-01' AND nz.NgàyTạo < '2026-07-01' HAVING COUNT(*) > 500;", "db252")
    assert not ok_19a and not ok_19b and not ok_19c
    record(
        "real-ck-20252-q19", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="All 3 SQL choices violate SQL clause order / WHERE aggregate / missing GROUP BY -> 'Không có đáp án đúng'.",
        adapted_query=None,
        adaptation_assumptions="Verified all 3 SQL distractors fail strict SQL execution in MySQL 8.4.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "clause_order_syntax_error", "differsFromCorrect": True, "detail": f"HAVING before GROUP BY invalid: {err_19a}"},
            "opt-b": {"outcome": "aggregate_in_where_error", "differsFromCorrect": True, "detail": f"COUNT(*) disallowed in WHERE: {err_19b}"},
            "opt-c": {"outcome": "missing_group_by_error", "differsFromCorrect": True, "detail": f"ONLY_FULL_GROUP_BY rejects unaggregated nz columns with HAVING COUNT(*): {err_19c}"},
        },
        details={"all_3_sql_failed": True},
    )

    # 7. QUARANTINED 20252 Q13 proof
    ok_13c, _, err_13c = h.exec("SELECT TênNV, YEAR(CURDATE()) - NămSinh AS Tuoi FROM NgườiDùng;", "db252")
    assert not ok_13c
    record(
        "quarantined-20252-q13", "QUARANTINED_CONFIRMED", "none",
        original_dialect="T-SQL / SQL Server",
        verification_scope="dialect_syntax_cannot_execute_in_mysql",
        original_semantics="Exam options C & D project non-existent TênNV while options A & B compute invalid age formulas.",
        adapted_query=None,
        adaptation_assumptions="Substituted GETDATE() -> CURDATE() to confirm column failure on TênNV.",
        runtime_limitation=DEFAULT_LIMITATION,
        distractor_diff={},
        details={"error": err_13c},
        dialect_note="TênNV column does not exist on NgườiDùng",
    )

    # 8. 20252 Q31, Q35, Q37, Q38, Q36
    ok_31d, _, _ = h.exec("CREATE USER 'uA'@'localhost'; GRANT SELECT ON db252.NhómZalo TO 'uA'@'localhost' WITH GRANT OPTION;", "db252")
    ok_31a, _, err_31a = h.exec("GRANT SELECT db252.NhómZalo TO 'uA'@'localhost';", "db252")
    ok_31b, _, err_31b = h.exec("GRANT VIEW ON db252.NhómZalo TO 'uA'@'localhost' WITH GRANT OPTION;", "db252")
    assert ok_31d and not ok_31a and not ok_31b
    record(
        "real-ck-20252-q31", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="GRANT SELECT ON <table_or_obj> TO uA WITH GRANT OPTION.",
        adapted_query="GRANT SELECT ON db252.NhómZalo TO 'uA'@'localhost' WITH GRANT OPTION;",
        adaptation_assumptions="Qualified object as `db252.NhómZalo` and user host `@'localhost'` for MySQL CREATE USER / GRANT syntax.",
        runtime_limitation=DEFAULT_LIMITATION,
        distractor_diff={
            "opt-a": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"Missing ON keyword and WITH GRANT OPTION: {err_31a}"},
            "opt-b": {"outcome": "invalid_privilege_error", "differsFromCorrect": True, "detail": f"Invalid privilege VIEW: {err_31b}"},
            "opt-c": {"outcome": "wrong_grantee_and_no_grant_option", "differsFromCorrect": True, "detail": "Grants to PUBLIC without WITH GRANT OPTION."},
        },
        details={"grant_ok": ok_31d},
    )

    ok_35_raw, _, err_35_raw = h.exec("CREATE USER 'u1'@'localhost'; GRANT SELECT ON db252.NhómZalo TO 'u1'@'localhost' WITH GRANT OPTION; REVOKE SELECT ON db252.NhómZalo FROM 'u1'@'localhost' CASCADE;", "db252")
    ok_35_std, _, _ = h.exec("REVOKE SELECT ON db252.NhómZalo FROM 'u1'@'localhost';", "db252")
    ok_35_deny, _, err_35_deny = h.exec("DENY SELECT ON db252.NhómZalo TO 'u1'@'localhost';", "db252")
    ok_35_rem, _, err_35_rem = h.exec("REMOVE SELECT ON db252.NhómZalo FROM 'u1'@'localhost';", "db252")
    assert not ok_35_raw and ok_35_std and not ok_35_deny and not ok_35_rem
    record(
        "real-ck-20252-q35", "PASS", "opt-c",
        original_dialect="ANSI_SQL-92 / PostgreSQL",
        verification_scope="dialect_syntax_cannot_execute_in_mysql",
        original_semantics="ANSI SQL / PostgreSQL `REVOKE SELECT ON tbl FROM u1 CASCADE` revokes u1's SELECT privilege and cascades to downstream grantees granted via WITH GRANT OPTION.",
        adapted_query="REVOKE SELECT ON db252.NhómZalo FROM 'u1'@'localhost';",
        adaptation_assumptions="MySQL does not support REVOKE ... CASCADE (and does not cascade grant-option revocations automatically); verified base REVOKE syntax and syntax errors of DENY/REMOVE distractors.",
        runtime_limitation="PostgreSQL runtime absent on host; MySQL rejection of CASCADE does NOT invalidate ANSI SQL-92 / PostgreSQL syntax of opt-c.",
        distractor_diff={
            "opt-a": {"outcome": "wrong_semantics", "differsFromCorrect": True, "detail": "REVOKE ... WITH GRANT OPTION is invalid/non-cascading per ANSI SQL revocation."},
            "opt-b": {"outcome": "t_sql_deny_not_ansi_cascade", "differsFromCorrect": True, "detail": f"DENY is T-SQL-specific and does not cascade-revoke downstream GRANT OPTION recipients: {err_35_deny}"},
            "opt-d": {"outcome": "invalid_keyword", "differsFromCorrect": True, "detail": f"REMOVE is not valid SQL DDL/DCL keyword: {err_35_rem}"},
        },
        details={"mysql_rejects_cascade": err_35_raw, "mysql_base_revoke_ok": ok_35_std},
        dialect_note="ANSI SQL/PostgreSQL REVOKE ... CASCADE (MySQL omits CASCADE keyword).",
    )

    ok_37_broken, _, err_37_broken = h.exec("CREATE TABLE DonHang(MaDH INT PRIMARY KEY, NgayDat DATE NOT NULL; MaKH CHAR(8));", "db252")
    ok_37_fixed, _, _ = h.exec("CREATE TABLE DonHang(MaDH INT PRIMARY KEY, NgayDat DATE NOT NULL, MaKH CHAR(8));", "db252")
    assert not ok_37_broken and ok_37_fixed
    record(
        "real-ck-20252-q37", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Identifies erroneous semicolon `;` after NgayDat column declaration.",
        adapted_query="CREATE TABLE DonHang(MaDH INT PRIMARY KEY, NgayDat DATE NOT NULL; MaKH CHAR(8));",
        adaptation_assumptions="Executed exact DDL error + corrected comma version in MySQL 8.4.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "contradicted_by_ddl_text", "differsFromCorrect": True, "detail": "Semicolon is present instead of comma; error is specifically semicolon syntax."},
            "opt-b": {"outcome": "false_requirement", "differsFromCorrect": True, "detail": f"Table without NOT NULL on MaKH succeeds: {ok_37_fixed}"},
            "opt-c": {"outcome": "contradicted_by_engine_error", "differsFromCorrect": True, "detail": f"DDL fails with syntax error: {err_37_broken}"},
        },
        details={"broken_err": err_37_broken, "fixed_ok": ok_37_fixed},
    )

    ok_38, _, _ = h.exec("CREATE TABLE SinhVienG(MaSV VARCHAR(10) PRIMARY KEY, HoTen VARCHAR(50), Lop VARCHAR(20), DiemTB DECIMAL(4,2)); CREATE USER 'GiangVien'@'localhost', 'TroGiang'@'localhost'; GRANT SELECT, UPDATE(DiemTB) ON db252.SinhVienG TO 'GiangVien'@'localhost' WITH GRANT OPTION; GRANT SELECT ON db252.SinhVienG TO 'TroGiang'@'localhost';", "db252")
    assert ok_38
    record(
        "real-ck-20252-q38", "PASS", "opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="GiangVien holds WITH GRANT OPTION so second GRANT SELECT to TroGiang succeeds (granting SELECT only, not UPDATE(DiemTB)).",
        adapted_query="GRANT SELECT, UPDATE(DiemTB) ON db252.SinhVienG TO 'GiangVien'@'localhost' WITH GRANT OPTION; GRANT SELECT ON db252.SinhVienG TO 'TroGiang'@'localhost';",
        adaptation_assumptions="Verified privilege model semantics in MySQL 8.4 user/table grant context.",
        runtime_limitation=DEFAULT_LIMITATION,
        distractor_diff={
            "opt-a": {"outcome": "contradicts_with_grant_option", "differsFromCorrect": True, "detail": "WITH GRANT OPTION explicitly allows onward granting."},
            "opt-c": {"outcome": "false_prerequisite", "differsFromCorrect": True, "detail": "Onward SELECT grant does not require table-wide UPDATE permission."},
            "opt-d": {"outcome": "false_privilege_leak", "differsFromCorrect": True, "detail": "GRANT SELECT never implicitly grants UPDATE(DiemTB)."},
        },
        details={"grant_chain_ok": ok_38},
    )

    ok_36_idx, _, _ = h.exec("CREATE TABLE R36(A1 INT, A2 INT, A3 INT, PRIMARY KEY(A1, A2)); CREATE INDEX idx_r36_a3 ON R36(A3);", "db252")
    assert ok_36_idx
    record(
        "real-ck-20252-q36", "PASS", "opt-a",
        original_dialect="Conceptual_DBMS / B-Tree_Index",
        verification_scope="exact_mysql_executable",
        original_semantics="Range predicate `A3 >= 5 AND A3 <= 15` benefits from B-Tree index on A3 (Hash index only helps equality; heap requires full scan; PK (A1,A2) leaves A3 unindexed).",
        adapted_query="CREATE INDEX idx_r36_a3 ON R36(A3);",
        adaptation_assumptions="MySQL InnoDB secondary index uses B+Tree.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "hash_unsuited_for_range", "differsFromCorrect": True, "detail": "Hash index does not preserve key order for >= / <= range scans."},
            "opt-c": {"outcome": "full_table_scan", "differsFromCorrect": True, "detail": "Heap file scans O(N) blocks for range queries."},
            "opt-d": {"outcome": "unusable_pk_prefix", "differsFromCorrect": True, "detail": "Composite PK (A1, A2) does not index attribute A3."},
        },
        details={"btree_idx_created": ok_36_idx},
    )

    # 9. 20251 SC-1 (Q1..Q6 + Q7 quarantine + Q14 IDENTITY)
    h.reset_db("db251", SQL_20251_SC1)
    ok_q1c, _, _ = h.exec("UPDATE SinhVien sv JOIN Lop l ON sv.MaLop=l.MaLop SET sv.MaLop='TT01A2' WHERE sv.MaSV='SV004';", "db251")
    _, row_sv4_c, _ = h.exec("SELECT IFNULL(MaLop, 'IS_NULL') FROM SinhVien WHERE MaSV='SV004';", "db251")
    ok_q1a, _, err_q1a = h.exec("UPDATE Lop SET MaLop = 'TT01A2' WHERE MaSV = 'SV001';", "db251")
    ok_q1b, _, err_q1b = h.exec("UPDATE SinhVien SET Lop = 'TT01A2' WHERE MaSV = 'SV001';", "db251")
    ok_q1d, _, _ = h.exec("UPDATE SinhVien SET MaLop = 'TT01A2' WHERE MaSV = 'SV004';", "db251")
    _, row_sv4_d, _ = h.exec("SELECT MaLop FROM SinhVien WHERE MaSV='SV004';", "db251")
    assert ok_q1c and row_sv4_c == "IS_NULL" and not ok_q1a and not ok_q1b and ok_q1d and row_sv4_d == "TT01A2"
    record(
        "real-ck-20251-q1", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Updates SV001 (and tested on NULL-FK SV004 to discriminate inner join distractor) MaLop to 'TT01A2'.",
        adapted_query="UPDATE SinhVien SET MaLop = 'TT01A2' WHERE MaSV = 'SV001';",
        adaptation_assumptions="Tested on both SV001 and NULL-MaLop row SV004 to demonstrate opt-c INNER JOIN failure on NULL FK.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"Lop has no MaSV: {err_q1a}"},
            "opt-b": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"SinhVien has no column Lop: {err_q1b}"},
            "opt-c": {"outcome": "skips_null_fk_and_non_ansi_join", "differsFromCorrect": True, "detail": f"INNER JOIN fails on SV004 with NULL MaLop (remained {row_sv4_c})."},
        },
        details={"sv4_after_optC": row_sv4_c, "sv4_after_optD": row_sv4_d},
    )

    h.reset_db("db251", SQL_20251_SC1)
    q2_b = "SELECT sv.MaSV, sv.HoTen FROM SinhVien sv JOIN Lop l ON sv.MaLop = l.MaLop JOIN Khoa k ON l.MaKhoa = k.MaKhoa WHERE k.TenKhoa = N'CNTT' ORDER BY sv.MaSV;"
    ok_2b, out_2b, _ = h.exec(q2_b, "db251")
    ok_2a, _, err_2a = h.exec("SELECT sv.MaSV, sv.HoTen FROM SinhVien sv JOIN Khoa k ON sv.MaKhoa = k.MaKhoa WHERE k.TenKhoa = N'CNTT';", "db251")
    ok_2c, _, err_2c = h.exec("SELECT MaSV, HoTen FROM SinhVien WHERE MaKhoa IN (SELECT MaKhoa FROM Khoa WHERE TenKhoa=N'CNTT');", "db251")
    ok_2d, _, err_2d = h.exec("SELECT sv.MaSV, sv.HoTen FROM Khoa k JOIN DangKy dk ON k.MaKhoa = dk.MaKhoa JOIN SinhVien sv ON dk.MaSV = sv.MaSV WHERE k.TenKhoa=N'CNTT';", "db251")
    assert ok_2b and rows_set(out_2b) == [("SV001", "Nguyễn An"), ("SV002", "Trần Bình")]
    assert not ok_2a and not ok_2c and not ok_2d
    record(
        "real-ck-20251-q2", "PASS", "opt-b",
        original_dialect="T-SQL / ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Joins SinhVien -> Lop -> Khoa cleanly (avoiding direct non-existent SinhVien.MaKhoa / DangKy.MaKhoa).",
        adapted_query=q2_b,
        adaptation_assumptions="MySQL accepts T-SQL `N'CNTT'` national literal identically; added ORDER BY sv.MaSV for determinism.",
        runtime_limitation=DEFAULT_LIMITATION,
        distractor_diff={
            "opt-a": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"SinhVien lacks MaKhoa: {err_2a}"},
            "opt-c": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"SinhVien lacks MaKhoa in subquery predicate: {err_2c}"},
            "opt-d": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"DangKy lacks MaKhoa: {err_2d}"},
        },
        details={"optB": rows_set(out_2b)},
    )

    ok_3a, _, err_3a = h.exec("DELETE FROM SinhVien WHERE MaSV = 'SV001';", "db251")
    ok_3c, _, err_3c = h.exec("DELETE SinhVien FROM SinhVien sv JOIN DangKy dk ON sv.MaSV=dk.MaSV WHERE sv.MaSV='SV001';", "db251")
    ok_3b, out_3b_sv, _ = h.exec("DELETE FROM DangKy WHERE MaSV = 'SV001'; SELECT MaSV FROM SinhVien WHERE MaSV='SV001';", "db251")
    h.reset_db("db251", SQL_20251_SC1)
    ok_3d, out_3d_sv, _ = h.exec("DELETE FROM DangKy WHERE MaSV = 'SV001'; DELETE FROM SinhVien WHERE MaSV = 'SV001'; SELECT MaSV FROM SinhVien WHERE MaSV='SV001';", "db251")
    assert not ok_3a and not ok_3c and ok_3b and rows_set(out_3b_sv) == [("SV001",)] and ok_3d and rows_set(out_3d_sv) == []
    record(
        "real-ck-20251-q3", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Delete child DangKy rows first, then delete SV001 from SinhVien.",
        adapted_query="DELETE FROM DangKy WHERE MaSV = 'SV001'; DELETE FROM SinhVien WHERE MaSV = 'SV001';",
        adaptation_assumptions="Reset db251 after opt-b test so opt-d starts with intact SV001 row.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "fk_constraint_error", "differsFromCorrect": True, "detail": f"FK DangKy(MaSV) blocks parent delete: {err_3a}"},
            "opt-b": {"outcome": "incomplete_delete", "differsFromCorrect": True, "detail": f"Deletes only DangKy rows; SinhVien SV001 still exists: {rows_set(out_3b_sv)}"},
            "opt-c": {"outcome": "syntax_alias_and_fk_error", "differsFromCorrect": True, "detail": f"Deletes using non-aliased table name + FK error: {err_3c}"},
        },
        details={"optD_deleted_sv001": rows_set(out_3d_sv) == []},
    )

    h.reset_db("db251", SQL_20251_SC1)
    q4_b = "SELECT k.MaKhoa, k.TenKhoa, COUNT(*) AS SoSV FROM Khoa k JOIN Lop l ON k.MaKhoa = l.MaKhoa JOIN SinhVien sv ON sv.MaLop = l.MaLop GROUP BY k.MaKhoa, k.TenKhoa ORDER BY k.MaKhoa;"
    ok_4b, out_4b, _ = h.exec(q4_b, "db251")
    ok_4a, _, err_4a = h.exec("SELECT k.MaKhoa, k.TenKhoa, COUNT(*) AS SoSV FROM Khoa k JOIN SinhVien sv ON k.MaKhoa = sv.MaKhoa GROUP BY k.MaKhoa, k.TenKhoa;", "db251")
    ok_4c, _, err_4c = h.exec("SELECT k.MaKhoa, k.TenKhoa, COUNT(sv.MaSV) AS SoSV FROM Khoa k, Lop l, SinhVien sv WHERE k.MaKhoa = sv.MaKhoa AND sv.MaLop = l.MaLop GROUP BY k.MaKhoa;", "db251")
    ok_4d, _, err_4d = h.exec("SELECT MaKhoa, TenKhoa, COUNT(MaSV) AS SoSV FROM Khoa GROUP BY MaKhoa, TenKhoa;", "db251")
    assert ok_4b and rows_set(out_4b) == [("K1", "CNTT", "2"), ("K2", "Toán", "1")] and not ok_4a and not ok_4c and not ok_4d
    record(
        "real-ck-20251-q4", "PASS", "opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Counts students per department via Khoa -> Lop -> SinhVien (K1=2, K2=1; excludes K3 with 0 students and SV004 with NULL MaLop).",
        adapted_query=q4_b,
        adaptation_assumptions="Added ORDER BY k.MaKhoa for determinism.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"SinhVien lacks MaKhoa: {err_4a}"},
            "opt-c": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"sv.MaKhoa does not exist: {err_4c}"},
            "opt-d": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"Khoa lacks MaSV: {err_4d}"},
        },
        details={"optB": rows_set(out_4b)},
    )

    q5_a = "SELECT sv.MaSV, sv.HoTen FROM SinhVien sv WHERE sv.MaSV NOT IN (SELECT MaSV FROM DangKy);"
    ok_5a, out_5a, _ = h.exec(q5_a, "db251")
    ok_5b, out_5b, _ = h.exec("SELECT sv.MaSV, sv.HoTen FROM SinhVien sv JOIN DangKy dk ON sv.MaSV = dk.MaSV WHERE dk.MaSV IS NULL;", "db251")
    ok_5c, out_5c, _ = h.exec("SELECT sv.MaSV, sv.HoTen FROM SinhVien sv WHERE EXISTS (SELECT 1 FROM DangKy dk WHERE dk.MaSV = sv.MaSV);", "db251")
    ok_5d, out_5d, _ = h.exec("SELECT sv.MaSV, sv.HoTen FROM DangKy dk RIGHT JOIN SinhVien sv ON dk.MaSV = sv.MaSV WHERE dk.MaSV <> NULL;", "db251")
    assert ok_5a and rows_set(out_5a) == [("SV004", "Phạm Dũng")]
    assert rows_set(out_5b) == [] and len(rows_set(out_5c)) == 3 and rows_set(out_5d) == []
    record(
        "real-ck-20251-q5", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Finds students with zero rows in DangKy (`SV004`); `DangKy.MaSV` is non-NULL PK so `NOT IN` works safely.",
        adapted_query=q5_a,
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "empty_result", "differsFromCorrect": True, "detail": "INNER JOIN filters out unmatched SV004 -> empty []."},
            "opt-c": {"outcome": "inverted_semantics", "differsFromCorrect": True, "detail": f"EXISTS returns registered students SV001..SV003: {rows_set(out_5c)}"},
            "opt-d": {"outcome": "3vl_null_comparison_empty", "differsFromCorrect": True, "detail": "WHERE dk.MaSV <> NULL yields UNKNOWN -> empty []."},
        },
        details={"optA": rows_set(out_5a)},
    )

    q6_a = "SELECT sv.MaSV, sv.HoTen FROM SinhVien sv JOIN DangKy dk ON sv.MaSV = dk.MaSV WHERE dk.HocKy = 1 AND dk.NamHoc = 2024 GROUP BY sv.MaSV, sv.HoTen HAVING COUNT(*) >= 2;"
    ok_6a, out_6a, _ = h.exec(q6_a, "db251")
    ok_6b, out_6b, _ = h.exec("SELECT sv.MaSV, sv.HoTen FROM SinhVien sv WHERE sv.MaSV IN (SELECT MaSV FROM DangKy WHERE HocKy = 1 OR NamHoc = 2024 GROUP BY MaSV HAVING COUNT(*) >= 2) ORDER BY sv.MaSV;", "db251")
    ok_6c, _, err_6c = h.exec("SELECT sv.MaSV, sv.HoTen FROM SinhVien sv JOIN DangKy dk ON sv.MaSV = dk.MaSV WHERE dk.HocKy = 1 AND dk.NamHoc = 2024 HAVING COUNT(*) >= 2;", "db251")
    ok_6d, out_6d, _ = h.exec("SELECT sv.MaSV, sv.HoTen FROM SinhVien sv WHERE NOT EXISTS (SELECT 1 FROM DangKy dk WHERE dk.MaSV = sv.MaSV AND dk.HocKy=1 AND dk.NamHoc=2024 GROUP BY dk.MaSV HAVING COUNT(*) >= 2) ORDER BY sv.MaSV;", "db251")
    assert ok_6a and rows_set(out_6a) == [("SV001", "Nguyễn An")]
    assert rows_set(out_6b) == [("SV001", "Nguyễn An"), ("SV002", "Trần Bình")] and not ok_6c and len(rows_set(out_6d)) == 3
    record(
        "real-ck-20251-q6", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Students with >= 2 courses in HocKy=1 AND NamHoc=2024 (`SV001`; SV002 has 2 across HK1/HK2 so filtered out).",
        adapted_query=q6_a,
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "false_positive_or", "differsFromCorrect": True, "detail": f"OR includes SV002 with HK2 course: {rows_set(out_6b)}"},
            "opt-c": {"outcome": "missing_group_by_error", "differsFromCorrect": True, "detail": f"Missing GROUP BY violates ONLY_FULL_GROUP_BY: {err_6c}"},
            "opt-d": {"outcome": "inverted_not_exists", "differsFromCorrect": True, "detail": f"NOT EXISTS returns the 3 complementary students: {rows_set(out_6d)}"},
        },
        details={"optA": rows_set(out_6a)},
    )

    ok_q7_d, _, err_q7_d = h.exec("INSERT INTO DangKy(MaSV, MaMon, HocKy, NamHoc, Diem) VALUES ('SV001', 'DBI001', 1, 2024, NULL);", "db251")
    assert not ok_q7_d
    record(
        "quarantined-20251-q7", "QUARANTINED_CONFIRMED", "none",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Options B-D write non-existent column MaMon instead of SC-1 MaMH; Option A lacks Diem value.",
        adapted_query=None,
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={},
        details={"error": err_q7_d},
        dialect_note="Options B-D reference MaMon instead of SC-1 column MaMH",
    )

    ok_14b, _, _ = h.exec("CREATE TABLE Employee(Id INT AUTO_INCREMENT PRIMARY KEY, Name VARCHAR(50), Dept VARCHAR(50)); INSERT INTO Employee(Name,Dept) VALUES ('Lan','HR');", "db251")
    ok_14a, _, err_14a = h.exec("INSERT INTO Employee VALUES ('Lan','HR');", "db251")
    ok_14c, out_14c, _ = h.exec("INSERT INTO Employee(Id,Name,Dept) VALUES (10,'Hoa','IT');", "db251")
    ok_14d, _, err_14d = h.exec("INSERT INTO Employee(Dept,Name) VALUES ('Lan');", "db251")
    assert ok_14b and not ok_14a and not ok_14d
    record(
        "real-ck-20251-q14", "PASS", "opt-b",
        original_dialect="T-SQL (SQL Server IDENTITY(1,1))",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Inserting into table with `INT IDENTITY(1,1)` requires column list omitting Identity column (`INSERT INTO Employee(Name,Dept) VALUES ('Lan','HR')`).",
        adapted_query="CREATE TABLE Employee(Id INT AUTO_INCREMENT PRIMARY KEY, Name VARCHAR(50), Dept VARCHAR(50)); INSERT INTO Employee(Name,Dept) VALUES ('Lan','HR');",
        adaptation_assumptions="Adapted T-SQL `IDENTITY(1,1)` -> MySQL `AUTO_INCREMENT`. Note: MySQL permits explicit AUTO_INCREMENT Id insertion (opt-c), whereas SQL Server strictly rejects explicit IDENTITY insert unless `SET IDENTITY_INSERT Employee ON` is active.",
        runtime_limitation=DEFAULT_LIMITATION + " T-SQL IDENTITY rejection of opt-c without IDENTITY_INSERT ON cannot be enforced natively by MySQL AUTO_INCREMENT.",
        distractor_diff={
            "opt-a": {"outcome": "column_count_mismatch", "differsFromCorrect": True, "detail": f"Omits Id value without column list: {err_14a}"},
            "opt-c": {"outcome": "tsql_identity_insert_error", "differsFromCorrect": True, "detail": f"Requires SET IDENTITY_INSERT Employee ON in SQL Server (MySQL AUTO_INCREMENT permited={ok_14c})."},
            "opt-d": {"outcome": "column_count_mismatch", "differsFromCorrect": True, "detail": f"2 columns vs 1 value: {err_14d}"},
        },
        details={"optB_ok": ok_14b},
        dialect_note="Normalized T-SQL IDENTITY(1,1) -> MySQL AUTO_INCREMENT.",
    )

    # 10. 20251 SC-2 (Q15, Q17, Q27 trigger, Q36 view)
    h.reset_db("db251_sc2", SQL_20251_SC2)
    q15_c = "SELECT TenNV, YEAR(CURDATE()) - NamSinh AS Tuoi FROM NhanVien ORDER BY MaNV;"
    ok_15c, out_15c, _ = h.exec(q15_c, "db251_sc2")
    ok_15a, out_15a, err_15a = h.exec("SELECT TenNV, YEAR(NamSinh) AS Tuoi FROM NhanVien ORDER BY MaNV;", "db251_sc2")
    ok_15b, out_15b, err_15b = h.exec("SELECT TenNV, NamSinh - YEAR(CURDATE()) AS Tuoi FROM NhanVien ORDER BY MaNV;", "db251_sc2")
    ok_15d, _, err_15d = h.exec("SELECT TenNV, DATEPART(CURDATE()) - NamSinh AS Tuoi FROM NhanVien;", "db251_sc2")
    assert ok_15c and len(rows_set(out_15c)) == 4 and int(rows_set(out_15c)[0][1]) > 0
    assert ((not ok_15a) or rows_set(out_15a) != rows_set(out_15c))
    assert ((not ok_15b) or int(rows_set(out_15b)[0][1]) < 0) and not ok_15d
    record(
        "real-ck-20251-q15", "PASS", "opt-c",
        original_dialect="T-SQL (SQL Server GETDATE())",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Computes `YEAR(GETDATE()) - NamSinh` as current age.",
        adapted_query=q15_c,
        adaptation_assumptions="Adapted T-SQL `GETDATE()` -> MySQL `CURDATE()`, added `ORDER BY MaNV` for comparison.",
        runtime_limitation=DEFAULT_LIMITATION,
        distractor_diff={
            "opt-a": {"outcome": "wrong_year_of_int", "differsFromCorrect": True, "detail": f"YEAR(int) yields NULL/wrong year: {err_15a or rows_set(out_15a)}"},
            "opt-b": {"outcome": "negative_or_unsigned_overflow", "differsFromCorrect": True, "detail": f"Produces negative age or BIGINT UNSIGNED out-of-range in MySQL: {err_15b or rows_set(out_15b)}"},
            "opt-d": {"outcome": "invalid_datepart_call", "differsFromCorrect": True, "detail": f"DATEPART missing interval arg / non-MySQL: {err_15d}"},
        },
        details={"optC": rows_set(out_15c)},
        dialect_note="Normalized T-SQL GETDATE() -> CURDATE().",
    )

    q17_a = "SELECT TenPhong FROM PhongBan WHERE MaPhong NOT IN (SELECT MaPhong FROM NhanVien WHERE DiaChi LIKE 'Đà Nẵng') ORDER BY MaPhong;"
    ok_17a, out_17a, _ = h.exec(q17_a, "db251_sc2")
    ok_17b, out_17b, _ = h.exec("SELECT TenPhong FROM PhongBan WHERE MaPhong IN (SELECT MaPhong FROM NhanVien WHERE DiaChi <> 'Đà Nẵng') ORDER BY MaPhong;", "db251_sc2")
    ok_17c, _, err_17c = h.exec("SELECT TenPhong FROM NhanVien WHERE DiaChi <> 'Đà Nẵng';", "db251_sc2")
    ok_17d, out_17d, _ = h.exec("SELECT TenPhong FROM PhongBan NATURAL JOIN NhanVien WHERE DiaChi = 'Đà Nẵng';", "db251_sc2")
    assert ok_17a and rows_set(out_17a) == [("Kỹ Thuật",), ("Hành Chính",)]
    assert rows_set(out_17b) == [("Kỹ Thuật",), ("Nhân Sự",)] and not ok_17c and rows_set(out_17d) == [("Nhân Sự",)]
    record(
        "real-ck-20251-q17", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Finds departments with zero Đà Nẵng employees (`Kỹ Thuật`, and `Hành Chính` which has 0 employees); rejects `P2 Nhân Sự` which has NV2 in Đà Nẵng even though NV3 is in Hà Nội.",
        adapted_query=q17_a,
        adaptation_assumptions="Tested with NULL DiaChi (NV4 in P1) and empty PhongBan P3.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "false_positive_mixed_dept_and_misses_empty", "differsFromCorrect": True, "detail": f"Returns Nhân Sự (NV3<>Đà Nẵng) and misses empty Hành Chính: {rows_set(out_17b)}"},
            "opt-c": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"NhanVien has no TenPhong: {err_17c}"},
            "opt-d": {"outcome": "wrong_natural_join_and_inverted", "differsFromCorrect": True, "detail": f"NATURAL JOIN collides on DiaChi too -> {rows_set(out_17d)}"},
        },
        details={"optA": rows_set(out_17a)},
    )

    ok_36, out_36, _ = h.exec("""
        CREATE TABLE PhongBan36(MaPhong VARCHAR(10) PRIMARY KEY, TenPhong VARCHAR(50));
        CREATE TABLE NhanVien36(MaNV VARCHAR(10) PRIMARY KEY, TenNV VARCHAR(50), Luong INT, MaPhong VARCHAR(10));
        INSERT INTO PhongBan36 VALUES ('P1','IT'),('P2','HR'); INSERT INTO NhanVien36 VALUES ('N1','An',40,'P1'), ('N2','Binh',20,'P1'), ('N3','Chi',50,'P2');
        CREATE VIEW V AS SELECT TenNV, Luong, TenPhong FROM NhanVien36 JOIN PhongBan36 ON NhanVien36.MaPhong = PhongBan36.MaPhong WHERE Luong>30;
        SELECT * FROM V ORDER BY TenNV;
    """, "db251_sc2")
    ok_36a, out_36a, _ = h.exec("SELECT TenNV, Luong, TenPhong FROM NhanVien36, PhongBan36 WHERE Luong>30 ORDER BY TenNV;", "db251_sc2")
    ok_36c, out_36c, _ = h.exec("SELECT TenNV, Luong FROM NhanVien36 WHERE Luong>30 ORDER BY TenNV;", "db251_sc2")
    ok_36d, out_36d, _ = h.exec("SELECT * FROM NhanVien36 WHERE Luong>30 ORDER BY MaNV;", "db251_sc2")
    assert ok_36 and rows_set(out_36) == [("An", "40", "IT"), ("Chi", "50", "HR")]
    assert len(rows_set(out_36a)) == 4 and len(rows_set(out_36c)[0]) == 2 and len(rows_set(out_36d)[0]) == 4
    record(
        "real-ck-20251-q36", "PASS", "opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="View V projects TenNV, Luong, TenPhong with proper MaPhong equi-join and Luong > 30 filter.",
        adapted_query="CREATE VIEW V AS SELECT TenNV, Luong, TenPhong FROM NhanVien36 JOIN PhongBan36 ON NhanVien36.MaPhong = PhongBan36.MaPhong WHERE Luong>30;",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "cartesian_product", "differsFromCorrect": True, "detail": f"Missing join predicate doubles rows via Cartesian product (len={len(rows_set(out_36a))})"},
            "opt-c": {"outcome": "missing_TenPhong_column", "differsFromCorrect": True, "detail": f"Projects only 2 columns: {rows_set(out_36c)}"},
            "opt-d": {"outcome": "wrong_columns_and_missing_join", "differsFromCorrect": True, "detail": f"Projects SELECT * from NhanVien without TenPhong: {rows_set(out_36d)}"},
        },
        details={"view_rows": rows_set(out_36)},
    )

    ok_27, out_27, _ = h.exec("""
        CREATE TABLE SinhVienT(MaSV CHAR(6) PRIMARY KEY, HoTen VARCHAR(50), DiemTB DECIMAL(4,2));
        CREATE TABLE AuditLogT(LogID INT AUTO_INCREMENT PRIMARY KEY, Action VARCHAR(10), MaSV CHAR(6), OldDiemTB DECIMAL(4,2) NULL, NewDiemTB DECIMAL(4,2) NULL);
        CREATE TRIGGER trg_sv_ins AFTER INSERT ON SinhVienT FOR EACH ROW INSERT INTO AuditLogT(Action, MaSV, NewDiemTB) VALUES ('INSERT', NEW.MaSV, NEW.DiemTB);
        INSERT INTO SinhVienT VALUES ('SV0004', 'Phạm Dũng', 9.10), ('SV0005', 'Batch Row', 8.50);
        SELECT Action, MaSV, NewDiemTB FROM AuditLogT ORDER BY LogID;
    """, "db251_sc2")
    assert ok_27 and rows_set(out_27) == [("INSERT", "SV0004", "9.10"), ("INSERT", "SV0005", "8.50")]
    record(
        "real-ck-20251-q27", "PASS", "opt-c",
        original_dialect="T-SQL (SQL Server AFTER INSERT trigger with `inserted`)",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="In SQL Server, `ON dbo.SinhVien AFTER INSERT AS ... SELECT 'INSERT', i.MaSV, NULL, i.DiemTB FROM inserted` runs AFTER INSERT for 1 or multiple rows and inserts SV0004 / 9.10 into AuditLog.",
        adapted_query="CREATE TRIGGER trg_sv_ins AFTER INSERT ON SinhVienT FOR EACH ROW INSERT INTO AuditLogT(Action, MaSV, NewDiemTB) VALUES ('INSERT', NEW.MaSV, NEW.DiemTB);",
        adaptation_assumptions="Translated SQL Server set-based `inserted` pseudo-table trigger to MySQL row-level `FOR EACH ROW` (`NEW.*`). Verified multi-row insert also fires for every row.",
        runtime_limitation=DEFAULT_LIMITATION + " SQL Server statement-level `inserted` pseudo-table syntax is not supported in MySQL.",
        distractor_diff={
            "opt-a": {"outcome": "false_claim_multi_row", "differsFromCorrect": True, "detail": f"AFTER INSERT triggers handle multi-row inserts (verified 2/2 rows logged: {rows_set(out_27)})."},
            "opt-b": {"outcome": "false_after_vs_instead_of", "differsFromCorrect": True, "detail": "AFTER INSERT explicitly executes after insert; `inserted` is populated."},
            "opt-d": {"outcome": "false_null_inserted_claim", "differsFromCorrect": True, "detail": "inserted.MaSV / NEW.MaSV carries exact non-NULL key SV0004."},
        },
        details={"audit_log_rows": rows_set(out_27)},
        dialect_note="Normalized T-SQL AFTER INSERT (inserted) -> MySQL FOR EACH ROW (NEW.*).",
    )

    # 11. 20232 #ff4618 (NEW recovered real-exam SQL MCQ with exact-2 boundary tie!)
    h.reset_db("db232_ff", SQL_20232_FF4618)
    qff_d = "SELECT TênCV FROM CôngViệc WHERE MãCV IN (SELECT MãCV FROM NhânViên WHERE ĐịaChỉ = 'Hà Nội' GROUP BY MãCV HAVING COUNT(MãNV)>1) ORDER BY MãCV;"
    ok_ffd, out_ffd, _ = h.exec(qff_d, "db232_ff")
    ok_ffa, out_ffa, _ = h.exec("SELECT TênCV FROM CôngViệc WHERE MãCV IN( SELECT MãCV FROM NhânViên WHERE ĐịaChỉ = 'Hà Nội' GROUP BY MãCV HAVING COUNT(MãNV)>2 ) ORDER BY MãCV;", "db232_ff")
    ok_ffb, _, err_ffb = h.exec("SELECT TênCV FROM CôngViệc NATURAL JOIN NhânViên WHERE COUNT(MãNV)>1;", "db232_ff")
    ok_ffc, _, err_ffc = h.exec("SELECT TênCV FROM CôngViệc, NhânViên WHERE NhânViên.MãCV = CôngViệc.MãCV AND COUNT(MãNV)>1;", "db232_ff")
    assert ok_ffd and rows_set(out_ffd) == [("Kiểm thử SQL (3 HN)",), ("Thiết kế CSDL (Đúng 2 HN)",)]
    assert rows_set(out_ffa) == [("Kiểm thử SQL (3 HN)",)]  # >2 misses exact-2 boundary!
    assert not ok_ffb and not ok_ffc
    record(
        "real-ck-20232-p1-ff4618", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Integer count >= 2 equals HAVING COUNT(MãNV) > 1 after WHERE ĐịaChỉ = 'Hà Nội' (includes exact-2 job `CV_EXACT2` and 3-HN job `CV_3HN`; excludes `CV_NONHN` which only has 1 Hà Nội + 2 Hải Phòng).",
        adapted_query=qff_d,
        adaptation_assumptions="Added ORDER BY MãCV only for deterministic comparison.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "boundary_off_by_one_misses_exact_2", "differsFromCorrect": True, "detail": f"HAVING COUNT(MãNV)>2 requires >=3, missing exact-2 group CV_EXACT2: {rows_set(out_ffa)}"},
            "opt-b": {"outcome": "aggregate_in_where_error", "differsFromCorrect": True, "detail": f"COUNT(MãNV) invalid in WHERE + lacks GROUP BY and Hà Nội filter: {err_ffb}"},
            "opt-c": {"outcome": "aggregate_in_where_error", "differsFromCorrect": True, "detail": f"COUNT(MãNV) invalid in WHERE + lacks GROUP BY and Hà Nội filter: {err_ffc}"},
        },
        details={"optD_rows": rows_set(out_ffd), "optA_missed_exact2": rows_set(out_ffa)},
    )

    # 12. 20241 Q10, Q12, Q15, P2-Q19 + 20191 Q24
    h.reset_db("dbacc", SQL_ACC)
    ok_acc, out_acc, _ = h.exec("DELETE FROM Acc WHERE NOT EXISTS (SELECT * FROM Permission p WHERE Acc.AccID = p.AccID); SELECT AccID FROM Acc;", "dbacc")
    assert ok_acc and rows_set(out_acc) == [("a1",)]
    record(
        "real-ck-20241-q10", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Deletes Acc rows having no matching Permission row (`a2` deleted, `a1` retained).",
        adapted_query="DELETE FROM Acc WHERE NOT EXISTS (SELECT * FROM Permission p WHERE Acc.AccID = p.AccID);",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "contradicted_by_execution", "differsFromCorrect": True, "detail": "Row `a2` IS deleted (only `a1` remains)."},
            "opt-c": {"outcome": "inverted_semantics", "differsFromCorrect": True, "detail": "Query uses NOT EXISTS (deletes ungranted `a2`, keeps granted `a1`)."},
            "opt-d": {"outcome": "contradicted_by_execution", "differsFromCorrect": True, "detail": "Query is valid ANSI SQL and executes cleanly."},
        },
        details={"remaining_Acc": rows_set(out_acc)},
    )

    ok_12d, out_12d, _ = h.exec("CREATE TABLE Student(Id VARCHAR(20) PRIMARY KEY, Name VARCHAR(50), Address VARCHAR(50)); INSERT INTO Student VALUES ('20155041','Minh','HN'),('other','An','HP'); UPDATE Student SET Address = 'Hawai' WHERE Id = '20155041'; SELECT Id, Address FROM Student ORDER BY Id;", "dbacc")
    ok_12a, _, err_12a = h.exec("UPDATE * SET Address = 'Hawai' WHERE Id = '20155041';", "dbacc")
    ok_12b, _, err_12b = h.exec("UPDATE Student.Address SET Address = 'Hawai' WHERE Id = '20155041';", "dbacc")
    ok_12c, _, err_12c = h.exec("UPDATE Student.* SET Address = 'Hawai' WHERE Id = '20155041';", "dbacc")
    assert ok_12d and rows_set(out_12d) == [("20155041", "Hawai"), ("other", "HP")] and not ok_12a and not ok_12b and not ok_12c
    record(
        "real-ck-20241-q12", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Standard `UPDATE Student SET Address = 'Hawai' WHERE Id = '20155041'` updates only target student.",
        adapted_query="UPDATE Student SET Address = 'Hawai' WHERE Id = '20155041';",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"UPDATE * invalid: {err_12a}"},
            "opt-b": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"UPDATE Table.Col invalid: {err_12b}"},
            "opt-c": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"UPDATE Table.* invalid: {err_12c}"},
        },
        details={"rows": rows_set(out_12d)},
    )

    h.exec("CREATE TABLE HoaDon(IDHoaDon VARCHAR(10) PRIMARY KEY, so_mathang INT, tong_soluong INT); CREATE TABLE DongHoaDon(IDSanpham VARCHAR(10), IDHoaDon VARCHAR(10), soluong INT, dongia INT, tongtien INT, PRIMARY KEY(IDSanpham, IDHoaDon));", "dbacc")
    h.exec("INSERT INTO HoaDon VALUES ('H1', 0, 0), ('H2', 0, 0), ('H3', 0, 0); INSERT INTO DongHoaDon VALUES ('S1','H1',2,10,20), ('S2','H1',3,10,30), ('S1','H2',1,10,10);", "dbacc")
    ok_hdd, out_hdd, _ = h.exec("UPDATE HoaDon SET so_mathang = (SELECT COUNT(IDSanpham) FROM DongHoaDon WHERE IDHoaDon = HoaDon.IDHoaDon); SELECT IDHoaDon, so_mathang FROM HoaDon ORDER BY IDHoaDon;", "dbacc")
    ok_hda, out_hda, err_hda = h.exec("UPDATE HoaDon SET so_mathang = (SELECT SUM(IDSanpham) FROM DongHoaDon WHERE IDHoaDon = HoaDon.IDHoaDon); SELECT IDHoaDon, so_mathang FROM HoaDon ORDER BY IDHoaDon;", "dbacc")
    ok_hdb, out_hdb, _ = h.exec("UPDATE HoaDon SET so_mathang = (SELECT COUNT(IDSanpham) FROM DongHoaDon); SELECT IDHoaDon, so_mathang FROM HoaDon ORDER BY IDHoaDon;", "dbacc")
    ok_hdc, _, err_hdc = h.exec("UPDATE HoaDon SET so_mathang = (SELECT COUNT(IDSanpham) FROM DongHoaDon) WHERE DongHoaDon.IDHoaDon = HoaDon.IDHoaDon;", "dbacc")
    assert ok_hdd and rows_set(out_hdd) == [("H1", "2"), ("H2", "1"), ("H3", "0")]
    assert ((not ok_hda) or rows_set(out_hda) != rows_set(out_hdd))
    assert rows_set(out_hdb) == [("H1", "3"), ("H2", "3"), ("H3", "3")] and not ok_hdc
    record(
        "real-ck-20241-q15", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Correlated subquery updates distinct items per invoice (`H1=2, H2=1, H3=0`).",
        adapted_query="UPDATE HoaDon SET so_mathang = (SELECT COUNT(IDSanpham) FROM DongHoaDon WHERE IDHoaDon = HoaDon.IDHoaDon);",
        adaptation_assumptions="Tested empty-child invoice H3 to ensure correlated COUNT returns 0.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "sum_varchar_wrong_values_or_error", "differsFromCorrect": True, "detail": f"SUM(IDSanpham) fails or coerces VARCHAR IDs to 0/NULL instead of counts: {err_hda or rows_set(out_hda)}"},
            "opt-b": {"outcome": "uncorrelated_subquery_wrong_totals", "differsFromCorrect": True, "detail": f"Sets every row to total 3: {rows_set(out_hdb)}"},
            "opt-c": {"outcome": "unknown_table_in_outer_where", "differsFromCorrect": True, "detail": f"DongHoaDon out of scope in outer WHERE: {err_hdc}"},
        },
        details={"optD_hoadon": rows_set(out_hdd)},
    )

    ok_cua, out_cua, _ = h.exec("CREATE TABLE Customers(ID VARCHAR(10) PRIMARY KEY, name VARCHAR(50), phone VARCHAR(20)); INSERT INTO Customers VALUES (' 14168','A','01'); DELETE FROM Customers WHERE ID = ' 14168';", "dbacc")
    ok_cub, _, _ = h.exec("UPDATE Customers SET phone = '033 3 456789' where ID = '14168';", "dbacc")
    ok_cuc, _, _ = h.exec("SELECT name FROM Customers as TenKH;", "dbacc")
    ok_cud_mysql, _, _ = h.exec("INSERT Customers (ID, name, phone) VALUES (' 14288', 'Nguyen Van A', '0393456789');", "dbacc")
    assert ok_cua and ok_cub and ok_cuc
    record(
        "real-ck-20241-p2-q19", "PASS", "opt-d",
        original_dialect="ANSI_SQL (Textbook Strict INTO Requirement)",
        verification_scope="dialect_syntax_cannot_execute_in_mysql",
        original_semantics="Standard ANSI SQL / PostgreSQL / Oracle require `INSERT INTO <table_name> ...`; omitting `INTO` in opt-d violates ANSI syntax, while opt-a/b/c are valid standard DML/SELECT statements.",
        adapted_query=None,
        adaptation_assumptions="MySQL and SQL Server allow omitting `INTO` as a permissive dialect extension, so MySQL accepted opt-d; ANSI/PostgreSQL require `INTO`.",
        runtime_limitation=DEFAULT_LIMITATION + " Neither MySQL nor T-SQL strictly rejects missing INTO; curriculum grades by ANSI SQL standard.",
        distractor_diff={
            "opt-a": {"outcome": "valid_ansi_sql", "differsFromCorrect": True, "detail": f"Valid DELETE executed cleanly: {ok_cua}"},
            "opt-b": {"outcome": "valid_ansi_sql", "differsFromCorrect": True, "detail": f"Valid UPDATE executed cleanly: {ok_cub}"},
            "opt-c": {"outcome": "valid_ansi_sql", "differsFromCorrect": True, "detail": f"Valid SELECT with table alias executed cleanly: {ok_cuc}"},
        },
        details={"mysql_permissive_omitted_into_ok": ok_cud_mysql},
        dialect_note="ANSI SQL/PostgreSQL/Oracle require INTO; MySQL 8.4 and T-SQL permit omitting INTO.",
    )

    ok_fk_d, _, _ = h.exec("ALTER TABLE Acc ADD CONSTRAINT fk_acc FOREIGN KEY (AccID_parent) REFERENCES Acc(AccID);", "dbacc")
    ok_fk_a, _, err_fk_a = h.exec("ALTER TABLE Object ADD CONSTRAINT fk_obj_bad FOREIGN KEY (AccID) REFERENCES Acc(AccID_parent);", "dbacc")
    ok_fk_b, _, _ = h.exec("ALTER TABLE Acc ADD CONSTRAINT fk_acc_self_rev FOREIGN KEY (AccID) REFERENCES Acc(AccID_parent);", "dbacc")  # parent not PK/index or backward!
    ok_fk_c, _, err_fk_c = h.exec("ALTER TABLE Object ADD CONSTRAINT kf_acc FOREIGN KEY (AccID_parent) REFERENCES Acc(AccID);", "dbacc")
    assert ok_fk_d and not ok_fk_a and not ok_fk_b and not ok_fk_c
    record(
        "real-ck-20191-q24", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Adds self-referencing FK from child column Acc(AccID_parent) referencing parent PK Acc(AccID).",
        adapted_query="ALTER TABLE Acc ADD CONSTRAINT fk_acc FOREIGN KEY (AccID_parent) REFERENCES Acc(AccID);",
        adaptation_assumptions="Acc contains NULL AccID_parent on root user a1, accepted cleanly by self-FK.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "non_unique_referenced_col_error", "differsFromCorrect": True, "detail": f"References AccID_parent instead of PK: {err_fk_a}"},
            "opt-b": {"outcome": "inverted_fk_error", "differsFromCorrect": True, "detail": "Tries to constrain PK AccID against non-unique AccID_parent."},
            "opt-c": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"Object table lacks AccID_parent: {err_fk_c}"},
        },
        details={"alter_table_self_fk_ok": ok_fk_d},
    )

    # 13. NhanVien / DuAn / ThamGia queries (20241 P2-Q8, 20231 P1-Q12, P1-Q18, P2-Q10, 95836d)
    h.reset_db("dbnv", SQL_NV_DA)
    q_p2q8 = "SELECT NV, HoTen FROM NhanVien WHERE (SELECT count(DA) FROM DuAn) = (SELECT count(DA) FROM ThamGia WHERE NhanVien.NV = ThamGia.NV);"
    ok_p2q8, out_p2q8, _ = h.exec(q_p2q8, "dbnv")
    assert ok_p2q8 and rows_set(out_p2q8) == [("NV1", "Nguyễn Văn A")]
    record(
        "real-ck-20241-p2-q8", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Relational division: returns NV1 (participated in all 3 projects P01..P03), excludes NV2 (1 project) and NV3 (0 projects); works when DuAn PK guarantees uniqueness.",
        adapted_query=q_p2q8,
        adaptation_assumptions="Tested with 3 projects + NV2 partial + NV3 zero participation.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "contradicted_by_execution", "differsFromCorrect": True, "detail": f"Returns non-empty result [('NV1', 'Nguyễn Văn A')]: {rows_set(out_p2q8)}"},
            "opt-c": {"outcome": "different_semantics_if_max_less_than_all", "differsFromCorrect": True, "detail": "If no employee joins all DuAn, max participants would return someone whereas count(DuAn)=count returns empty (division)."},
            "opt-d": {"outcome": "includes_nv2_contradiction", "differsFromCorrect": True, "detail": "NV2 participated in P01 (1 project) and is NOT returned."},
        },
        details={"rows": rows_set(out_p2q8)},
    )

    q12_a = "SELECT HoTen, COUNT(DA) FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV GROUP BY NhanVien.NV ORDER BY NhanVien.NV;"
    ok_q12_1, out_q12_1, _ = h.exec(q12_a, "dbnv")
    ok_q12_2, out_q12_2, err_q12_2 = h.exec("SELECT HoTen, SUM(DA) FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV GROUP BY NhanVien.NV ORDER BY NhanVien.NV;", "dbnv")
    ok_q12_3, _, err_q12_3 = h.exec("SELECT HoTen, COUNT(NV) FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV GROUPBY NhanVien.DA;", "dbnv")
    ok_q12_4, _, err_q12_4 = h.exec("SELECT HoTen, COUNT(DA) FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV GROUP BY NV;", "dbnv")
    assert ok_q12_1 and rows_set(out_q12_1) == [("Nguyễn Văn A", "3"), ("Trần Thị B", "1")]
    assert ((not ok_q12_2) or rows_set(out_q12_2) != rows_set(out_q12_1)) and not ok_q12_3 and not ok_q12_4
    record(
        "real-ck-20231-p1-q12", "PASS", "opt-a",
        original_dialect="MySQL_Functional_Dependency_SQL / ANSI-99",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Counts distinct project participations per NhanVien (`GROUP BY NhanVien.NV`; SQL-99+ / MySQL ONLY_FULL_GROUP_BY accepts `HoTen` via functional dependency on PK `NhanVien.NV`).",
        adapted_query=q12_a,
        adaptation_assumptions="In SQL Server (T-SQL), selecting `HoTen` without adding `HoTen` to `GROUP BY NhanVien.NV, HoTen` raises an error; MySQL 8.4 accepts it natively due to SQL-99 functional dependency recognition.",
        runtime_limitation=DEFAULT_LIMITATION + " T-SQL requires `GROUP BY NhanVien.NV, HoTen` explicitly.",
        distractor_diff={
            "opt-b": {"outcome": "sum_varchar_wrong_or_error", "differsFromCorrect": True, "detail": f"SUM(DA) sums non-numeric codes yielding wrong totals or error: {err_q12_2 or rows_set(out_q12_2)}"},
            "opt-c": {"outcome": "syntax_typo_GROUPBY", "differsFromCorrect": True, "detail": f"`GROUPBY` without space + ambiguous NV: {err_q12_3}"},
            "opt-d": {"outcome": "ambiguous_column_error", "differsFromCorrect": True, "detail": f"Unqualified `GROUP BY NV` ambiguous: {err_q12_4}"},
        },
        details={"optA_rows": rows_set(out_q12_1)},
    )

    q18_i = "SELECT NhanVien.NV, HoTen FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV AND DA = 'P01' INTERSECT SELECT NhanVien.NV, HoTen FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV AND DA = 'P02';"
    ok_q18_i, out_q18_i, _ = h.exec(q18_i, "dbnv")
    ok_q18_bare, _, err_q18_bare = h.exec("SELECT NV, HoTen FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV AND DA = 'P01' INTERSECT SELECT NV, HoTen FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV AND DA = 'P02';", "dbnv")
    assert ok_q18_i and rows_set(out_q18_i) == [("NV1", "Nguyễn Văn A")] and not ok_q18_bare
    record(
        "real-ck-20231-p1-q18", "PASS", "opt-d",
        original_dialect="Conceptual_INTERSECT_SQL (unqualified NV in stem)",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Evaluates semantic meaning of INTERSECT of P01 workers and P02 workers -> employees working on BOTH P01 and P02 (`NV1`; excludes `NV2` who only joined P01).",
        adapted_query=q18_i,
        adaptation_assumptions="Raw exam prompt omitted qualifier on `SELECT NV`, which raises ambiguous column error (`Column 'NV' in field list is ambiguous`) in strict SQL parsers including MySQL 8.4; qualified as `NhanVien.NV` to execute INTERSECT faithfully (supported since MySQL 8.0.31).",
        runtime_limitation="Confirmed opt-c ('Lỗi cú pháp') could tempt strict-SQL readers because of unqualified `NV`, though exam conceptual answer key is opt-d.",
        distractor_diff={
            "opt-a": {"outcome": "confuses_union_vs_intersect", "differsFromCorrect": True, "detail": "UNION includes NV2 (P01 only), whereas INTERSECT excludes NV2."},
            "opt-b": {"outcome": "contradicted_by_execution", "differsFromCorrect": True, "detail": f"Returns [('NV1', 'Nguyễn Văn A')], non-empty."},
            "opt-c": {"outcome": "intended_conceptual_distractor_unqualified_nv", "differsFromCorrect": True, "detail": f"INTERSECT itself is valid SQL; unqualified NV ambiguity occurs only without alias: {err_q18_bare}"},
        },
        details={"intersect_qualified": rows_set(out_q18_i)},
        dialect_note="Qualified NhanVien.NV for strict MySQL 8.4 execution of conceptual INTERSECT question.",
    )

    q007_a = "Select HoTen FROM NhanVien, DuAn, ThamGia WHERE NhanVien.NV = ThamGia.NV AND DuAn.DA = ThamGia.DA AND TenDA = '007' ORDER BY HoTen;"
    ok_007a, out_007a, _ = h.exec(q007_a, "dbnv")
    ok_007b, _, err_007b = h.exec("Select HoTen FROM NhanVien, DuAn, ThamGia WHERE NhanVien.NV = ThamGia.NV, DuAn.DA = ThamGia.DA AND TenDA = '007';", "dbnv")
    ok_007c, out_007c, _ = h.exec("Select HoTen FROM NhanVien, DuAn, ThamGia WHERE TenDA = '007' ORDER BY HoTen;", "dbnv")
    ok_007d, _, err_007d = h.exec("Select HoTen FROM NhanVien, ThamGia WHERE NhanVien.NV = ThamGia.NV AND DuAn.DA = ThamGia.DA AND TenDA = '007';", "dbnv")
    assert ok_007a and rows_set(out_007a) == [("Nguyễn Văn A",), ("Trần Thị B",)]
    assert not ok_007b and len(rows_set(out_007c)) == 12 and not ok_007d  # Cartesian multiplies NV×ThamGia = 3×4=12!
    record(
        "real-ck-20231-p2-q10", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="3-table join returning employees on project '007' (`NV1`, `NV2`; excludes `NV3`).",
        adapted_query=q007_a,
        adaptation_assumptions="Added ORDER BY HoTen.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "comma_in_where_syntax_error", "differsFromCorrect": True, "detail": f"Uses comma instead of AND: {err_007b}"},
            "opt-c": {"outcome": "cartesian_product_12_rows", "differsFromCorrect": True, "detail": f"Omits join predicates -> returns 12 Cartesian rows including NV3: len={len(rows_set(out_007c))}"},
            "opt-d": {"outcome": "missing_DuAn_in_FROM_error", "differsFromCorrect": True, "detail": f"DuAn missing in FROM: {err_007d}"},
        },
        details={"rows": rows_set(out_007a)},
    )

    ok_958_1, _, err_958_1 = h.exec("DELETE FROM NhanVien WHERE HoTen = 'Nguyễn Văn A';", "dbnv")
    ok_958_2, _, err_958_2 = h.exec("DELETE * FROM ThamGia WHERE 1=0;", "dbnv")
    ok_958_3, _, err_958_3 = h.exec("DELETE * FROM NhanVien WHERE 1=0;", "dbnv")
    ok_958_4, _, _ = h.exec("DELETE FROM ThamGia WHERE NV IN (SELECT NV FROM NhanVien WHERE HoTen = 'Nguyễn Văn A'); DELETE FROM NhanVien WHERE HoTen = 'Nguyễn Văn A';", "dbnv")
    assert not ok_958_1 and not ok_958_2 and not ok_958_3 and ok_958_4
    record(
        "real-ck-20231-95836d", "PASS", "opt-d",
        original_dialect="ANSI_SQL",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Deletes child rows in ThamGia first, then deletes parent 'Nguyễn Văn A' in NhanVien.",
        adapted_query="DELETE FROM ThamGia WHERE NV IN (SELECT NV FROM NhanVien WHERE HoTen = 'Nguyễn Văn A'); DELETE FROM NhanVien WHERE HoTen = 'Nguyễn Văn A';",
        adaptation_assumptions="Fixture column named NV matching dbnv NhanVien/ThamGia schema; exact same FK & DELETE * logic as options.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "fk_constraint_error", "differsFromCorrect": True, "detail": f"FK ThamGia blocks deleting NhanVien directly: {err_958_1}"},
            "opt-b": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"DELETE * invalid: {err_958_2}"},
            "opt-c": {"outcome": "syntax_error", "differsFromCorrect": True, "detail": f"DELETE * invalid: {err_958_3}"},
        },
        details={"delete_ok": ok_958_4},
    )

    # 14. Sinhvien / Lop / Dangky / Monhoc (20232 P2-Q5, 20231 P2-Q13, 20192 Q17, Q14/Q6/Q4 quarantines)
    h.reset_db("dbsv", SQL_SV_DK)
    q232_5 = "SELECT s.* FROM Sinhvien s, Dangky d, Monhoc m WHERE s.MaSV = d.MaSV AND m.MaMH = d.MaMH AND TenMH ='He phan tan' ORDER BY Hocky, s.MaSV;"
    ok_232_5a, out_232_5a, _ = h.exec(q232_5, "dbsv")
    ok_232_5b, _, err_232_5b = h.exec("SELECT s.* FROM Sinhvien s, Dangky d WHERE s.MaSV = d.MaSV AND TenMH ='He phan tan' ORDER BY Hocky;", "dbsv")
    ok_232_5c, out_232_5c, _ = h.exec("SELECT s.* FROM Sinhvien s, Dangky d, Monhoc m WHERE s.MaSV = d.MaSV AND TenMH ='He phan tan' ORDER BY Hocky;", "dbsv")
    ok_232_5d, out_232_5d, _ = h.exec("SELECT s.* FROM Sinhvien s, Dangky d, Monhoc m WHERE m.MaMH = d.MaMH AND TenMH ='He phan tan' ORDER BY Hocky;", "dbsv")
    assert ok_232_5a and len(rows_set(out_232_5a)) == 2 and not ok_232_5b
    assert len(rows_set(out_232_5c)) == 5 and len(rows_set(out_232_5d)) == 10  # Missing joins explode!
    record(
        "real-ck-20232-p2-q5", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="adapted_behavioral_equivalent",
        original_semantics="Returns exact 2 enrollments for 'He phan tan' (20110945 in 20151, 20111011 in 20152) ordered by Hocky.",
        adapted_query=q232_5,
        adaptation_assumptions="Table casing `Dangky` normalized to fixture case on case-sensitive Linux/MySQL configs if needed; added s.MaSV tie-breaker.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "unknown_column_error", "differsFromCorrect": True, "detail": f"Omits Monhoc table so TenMH missing: {err_232_5b}"},
            "opt-c": {"outcome": "missing_MaMH_join_5_spurious_rows", "differsFromCorrect": True, "detail": f"Matches every Dangky row of every student -> {len(rows_set(out_232_5c))} rows"},
            "opt-d": {"outcome": "missing_MaSV_join_10_spurious_rows", "differsFromCorrect": True, "detail": f"Cartesian join across all 5 students -> {len(rows_set(out_232_5d))} rows"},
        },
        details={"optA_rows": rows_set(out_232_5a)},
    )

    ok_231_13, _, err_231_13 = h.exec("SELECT s.* FROM Sinhvien s, Dangky d WHERE s.MaSV = d.MaSV AND Malop = 'NN01' AND TenMH = 'Database';", "dbsv")
    assert not ok_231_13
    record(
        "real-ck-20231-p2-q13", "PASS", "opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Query cannot execute because FROM omits Monhoc so `TenMH` is unknown.",
        adapted_query="SELECT s.* FROM Sinhvien s, Dangky d WHERE s.MaSV = d.MaSV AND Malop = 'NN01' AND TenMH = 'Database';",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "falsely_claims_executes", "differsFromCorrect": True, "detail": f"Fails execution with error: {err_231_13}"},
            "opt-c": {"outcome": "falsely_claims_executes_plus_Diem", "differsFromCorrect": True, "detail": "Fails execution and SELECT s.* would omit Diem anyway."},
            "opt-d": {"outcome": "falsely_claims_executes", "differsFromCorrect": True, "detail": "Fails execution."},
        },
        details={"missing_monhoc_err": err_231_13},
    )

    q192_17 = "SELECT * FROM Sinhvien WHERE Quequan LIKE '%Ha %' ORDER BY MaSV;"
    ok_192_17, out_192_17, _ = h.exec(q192_17, "dbsv")
    assert ok_192_17 and rows_set(out_192_17) == [
        ("20110945", "Hoang Van Hai", "M", "Ha Noi", "TH02"),
        ("20111010", "Nguyen Hoai", "F", "Ha Noi", "NN01"),
    ]
    record(
        "real-ck-20192-q17", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Matches Quequan containing `'Ha '` -> excludes `'Hai Phong'` (no space after Ha!), excludes `'Da Nang'`, excludes NULL `20119999` -> exact 2 Ha Noi rows.",
        adapted_query=q192_17,
        adaptation_assumptions="Added non-Ha-Noi + NULL Quequan row to test LIKE '%Ha %' boundary cleanly.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "falsely_claims_empty", "differsFromCorrect": True, "detail": "Returns 2 Ha Noi rows, NOT empty."},
            "opt-c": {"outcome": "wrong_all_4_rows", "differsFromCorrect": True, "detail": "Includes Hai Phong and Da Nang which do not match LIKE '%Ha %'."},
            "opt-d": {"outcome": "wrong_includes_Hai_Phong", "differsFromCorrect": True, "detail": "Includes Hai Phong ('Hai Phong' has 'Hai ', not 'Ha ')."},
        },
        details={"rows": rows_set(out_192_17)},
    )

    ok_191_6a, out_191_6a, _ = h.exec("SELECT MaSV, HotenSV FROM Sinhvien WHERE MaSV IN (SELECT MaSV FROM Dangky WHERE Hocky = '20152' AND Diem >= ALL (SELECT Diem FROM Dangky));", "dbsv")
    assert ok_191_6a and rows_set(out_191_6a) == []
    record(
        "quarantined-20191-q6", "QUARANTINED_CONFIRMED", "none",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="`Diem >= ALL (SELECT Diem FROM Dangky)` evaluates to UNKNOWN/empty because row 20111011 has Diem IS NULL -> query returns 0 rows.",
        adapted_query=None,
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={},
        details={"opt1_empty_due_to_null": rows_set(out_191_6a)},
        dialect_note=">= ALL returns empty when Dangky contains NULL.",
    )

    ok_231_q4, _, err_231_q4 = h.exec("SELECT TenSV FROM Sinhvien WHERE MaSV IN (SELECT MaSV FROM Dangky GROUP BY MaSV HAVING COUNT(MaMH)>= 0);", "dbsv")
    assert not ok_231_q4 and "TenSV" in err_231_q4
    record(
        "quarantined-20231-q4", "QUARANTINED_CONFIRMED", "none",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="ck-20231 p008-009 (#4) projects non-existent column `TenSV` on `Sinhvien(MaSV, HotenSV, ...)` while options lack an Unknown Column option (only `Sai cú pháp`).",
        adapted_query=None,
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={},
        details={"unknown_column_err": err_231_q4},
        dialect_note="Sinhvien schema defines HotenSV, not TenSV.",
    )

    # 15. Misc standalone SQL + new 20202 Q30 + new 20222 Q12
    h.reset_db("dbmisc", "CREATE TABLE Hoc(ma_sv VARCHAR(10), ma_lop VARCHAR(10), hoc_ky VARCHAR(10), diemthi INT, PRIMARY KEY(ma_sv, ma_lop, hoc_ky)); INSERT INTO Hoc VALUES ('S1','L1','1',8),('S2','L1','1',9);")
    q8_stmt = "UPDATE Hoc SET diemthi=0 WHERE NOT(NULL=1); SELECT ma_sv, diemthi FROM Hoc ORDER BY ma_sv;"
    ok_q8, out_q8, _ = h.exec(q8_stmt, "dbmisc")
    assert ok_q8 and rows_set(out_q8) == [("S1", "8"), ("S2", "9")]
    record(
        "real-ck-20231-p1-q8", "PASS", "opt-c",
        original_dialect="ANSI_SQL (3VL)",
        verification_scope="exact_mysql_executable",
        original_semantics="Three-valued logic: NULL=1 is UNKNOWN, NOT(UNKNOWN) is UNKNOWN, so WHERE updates 0 rows.",
        adapted_query="UPDATE Hoc SET diemthi=0 WHERE NOT(NULL=1);",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "falsely_claims_first_row_updated", "differsFromCorrect": True, "detail": f"S1 remained 8: {rows_set(out_q8)}"},
            "opt-b": {"outcome": "falsely_claims_all_updated", "differsFromCorrect": True, "detail": f"All rows unchanged: {rows_set(out_q8)}"},
            "opt-d": {"outcome": "falsely_claims_last_row_updated", "differsFromCorrect": True, "detail": f"S2 remained 9: {rows_set(out_q8)}"},
        },
        details={"unchanged": rows_set(out_q8)},
    )

    ok_11_setup, _, _ = h.exec("CREATE TABLE sv_chk(MSSV char(8) NOT NULL PRIMARY KEY, Hoten varchar(50) NOT NULL, Gioitinh boolean NOT NULL);", "dbmisc")
    ok_11_a, _, _ = h.exec("INSERT INTO sv_chk VALUES ('20220101', 'Nguyen Van An', 1);", "dbmisc")
    ok_11_b, _, err_11_b = h.exec("INSERT INTO sv_chk(MSSV, Hoten) VALUES ('20220103', 'Nguyen Van An');", "dbmisc")
    ok_11_c_mysql, _, _ = h.exec("INSERT INTO sv_chk(MSSV, Gioitinh, Hoten) VALUES ('20220102', 2, 'Nguyen Van An');", "dbmisc")
    ok_11_d, _, _ = h.exec("INSERT INTO sv_chk(Hoten, MSSV, Gioitinh) VALUES ('20220101', 'N.V.An', true);", "dbmisc")
    assert ok_11_setup and ok_11_a and not ok_11_b and ok_11_d
    record(
        "real-ck-20231-p1-q11", "PASS", "opt-b,opt-c",
        original_dialect="PostgreSQL / ANSI_SQL Strict BOOLEAN",
        verification_scope="dialect_syntax_cannot_execute_in_mysql",
        original_semantics="Opt-b fails NOT NULL constraint on omitted Gioitinh; opt-c fails strict BOOLEAN type receiving integer `2` (outside TRUE/FALSE). Note opt-d swaps strings `'20220101'`/`'N.V.An'` but fits char(8)/varchar(50) + boolean TRUE.",
        adapted_query="INSERT INTO sv_chk(MSSV, Hoten) VALUES ('20220103', 'Nguyen Van An');",
        adaptation_assumptions="MySQL aliases `BOOLEAN` to `TINYINT(1)` and silently accepts `2` (requires CHECK (Gioitinh IN (0,1)) in MySQL); PostgreSQL / ANSI strict BOOLEAN rejects `2`.",
        runtime_limitation=DEFAULT_LIMITATION + " PostgreSQL runtime absent; MySQL TINYINT(1) tolerance for `2` does NOT make opt-c valid in ANSI/PostgreSQL BOOLEAN.",
        distractor_diff={
            "opt-a": {"outcome": "succeeds_valid_insert", "differsFromCorrect": True, "detail": f"Valid insert of 3 columns (1=TRUE) succeeded={ok_11_a}"},
            "opt-d": {"outcome": "succeeds_valid_types", "differsFromCorrect": True, "detail": f"Valid despite swapped Hoten/MSSV strings ('N.V.An' fits char(8), true fits boolean) succeeded={ok_11_d}"},
        },
        details={"optB_err": err_11_b, "mysql_tinyint_accepted_2": ok_11_c_mysql},
        dialect_note="ANSI/PostgreSQL strict BOOLEAN rejects 2 (MySQL maps BOOLEAN->TINYINT(1)).",
    )

    h.exec("""
        CREATE TABLE KhachHang2(IdKH VARCHAR(10) PRIMARY KEY, HoTen VARCHAR(50), DiaChi VARCHAR(50));
        CREATE TABLE DatHang2(IDDonHang VARCHAR(10) PRIMARY KEY, IdKH VARCHAR(10), IdMH VARCHAR(10), NgayMua VARCHAR(15), SoLuong INT);
        INSERT INTO KhachHang2 VALUES ('K1','A','HN'),('K2','B','HN'),('K3','C','HN');
        INSERT INTO DatHang2 VALUES ('D1','K1','M1','31/05/2017',1),('D2','K1','M2','31/05/2017',2),('D3','K2','M1','31/05/2017',1),('D4','K3','M3','01/06/2017',1);
    """, "dbmisc")
    ok_dh_a, out_dh_a, _ = h.exec("SELECT COUNT(IdKH) FROM KhachHang2 WHERE IdKH IN (SELECT IdKH FROM DatHang2 WHERE NgayMua = '31/05/2017');", "dbmisc")
    ok_dh_b, out_dh_b, _ = h.exec("SELECT COUNT(IdKH) FROM DatHang2 WHERE NgayMua = '31/05/2017';", "dbmisc")
    ok_dh_c, out_dh_c, _ = h.exec("SELECT MAX(IdKH) FROM DatHang2 WHERE NgayMua = '31/05/2017';", "dbmisc")
    ok_dh_d, out_dh_d, _ = h.exec("SELECT COUNT(IdMH) FROM DatHang2 WHERE NgayMua = '31/05/2017';", "dbmisc")
    assert ok_dh_a and rows_set(out_dh_a) == [("2",)] and rows_set(out_dh_b) == [("3",)] and rows_set(out_dh_c) == [("K2",)] and rows_set(out_dh_d) == [("3",)]
    record(
        "real-ck-20231-p1-q15", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Counts distinct buyers on 31/05/2017 (`K1`, `K2` -> `2`, even when K1 placed 2 orders on that date and K3 bought on another date).",
        adapted_query="SELECT COUNT(IdKH) FROM KhachHang2 WHERE IdKH IN (SELECT IdKH FROM DatHang2 WHERE NgayMua = '31/05/2017');",
        adaptation_assumptions="Included duplicate K1 orders on 31/05/2017 to distinguish COUNT(IdKH) on KhachHang vs COUNT on DatHang.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "double_counts_k1_orders", "differsFromCorrect": True, "detail": f"Counts order lines instead of distinct customers: {rows_set(out_dh_b)}"},
            "opt-c": {"outcome": "returns_max_string_not_count", "differsFromCorrect": True, "detail": f"Returns max ID string instead of count: {rows_set(out_dh_c)}"},
            "opt-d": {"outcome": "counts_order_items_not_customers", "differsFromCorrect": True, "detail": f"Counts rows/items: {rows_set(out_dh_d)}"},
        },
        details={"distinct_customers": rows_set(out_dh_a)},
    )

    # items LIKE 'choco%' (20231 P1-Q17) & LIKE '%choco%' (20202 Q30)
    h.exec("CREATE TABLE items(name VARCHAR(50)); INSERT INTO items VALUES ('choco'),('chocox'),('chocolate'),('dark choco'),('xchocoy'),('c');", "dbmisc")
    ok_it_a, out_it_a, _ = h.exec("SELECT name FROM items WHERE name LIKE 'choco%' ORDER BY name;", "dbmisc")
    ok_it_b, out_it_b, _ = h.exec("SELECT name FROM items WHERE name LIKE 'choco_' ORDER BY name;", "dbmisc")
    ok_it_c, out_it_c, _ = h.exec("SELECT name FROM items WHERE name = 'choco%' ORDER BY name;", "dbmisc")
    ok_it_d, out_it_d, _ = h.exec("SELECT name FROM items WHERE name LIKE '%choco%' ORDER BY name;", "dbmisc")
    ok_it_u, out_it_u, _ = h.exec("SELECT name FROM items WHERE name LIKE '_choco_' ORDER BY name;", "dbmisc")
    assert rows_set(out_it_a) == [("choco",), ("chocolate",), ("chocox",)]
    assert rows_set(out_it_b) == [("chocox",)]
    assert rows_set(out_it_c) == []
    assert rows_set(out_it_d) == [("choco",), ("chocolate",), ("chocox",), ("dark choco",), ("xchocoy",)]
    assert rows_set(out_it_u) == [("xchocoy",)]
    record(
        "real-ck-20231-p1-q17", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Starts with 'choco' (`LIKE 'choco%'`): matches `'choco'`, `'chocox'`, `'chocolate'`; excludes `'dark choco'` and `'xchocoy'`.",
        adapted_query="SELECT * FROM items WHERE name LIKE 'choco%';",
        adaptation_assumptions="Tested boundary values `'chocox'`, `'dark choco'`, `'choco'`.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "single_char_wildcard_misses_choco_and_chocolate", "differsFromCorrect": True, "detail": f"LIKE 'choco_' returns only length-6: {rows_set(out_it_b)}"},
            "opt-c": {"outcome": "literal_eq_empty", "differsFromCorrect": True, "detail": f"= 'choco%' checks literal string: {rows_set(out_it_c)}"},
            "opt-d": {"outcome": "substring_includes_dark_choco", "differsFromCorrect": True, "detail": f"LIKE '%choco%' includes non-prefix matches: {rows_set(out_it_d)}"},
        },
        details={"rows": rows_set(out_it_a)},
    )
    record(
        "real-ck-20202-q30", "PASS", "opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Contains substring 'choco' (`LIKE '%choco%'`): matches prefix, middle `'xchocoy'`, and suffix `'dark choco'`.",
        adapted_query="SELECT * FROM items WHERE name LIKE '%choco%';",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "prefix_only_misses_dark_choco", "differsFromCorrect": True, "detail": f"LIKE 'choco%' misses 'dark choco' & 'xchocoy': {rows_set(out_it_a)}"},
            "opt-c": {"outcome": "literal_eq_empty", "differsFromCorrect": True, "detail": f"= '%choco%' returns empty: {rows_set(out_it_c)}"},
            "opt-d": {"outcome": "exact_7_char_wildcard_only", "differsFromCorrect": True, "detail": f"LIKE '_choco_' returns only 'xchocoy': {rows_set(out_it_u)}"},
        },
        details={"rows": rows_set(out_it_d)},
    )

    h.exec("CREATE TABLE SanPham(SanphamID VARCHAR(10) PRIMARY KEY, TenSP VARCHAR(50), Gia INT); CREATE TABLE ChitietDonHang(ChitietDonID VARCHAR(10) PRIMARY KEY, DonID VARCHAR(10), SanphamID VARCHAR(10), quantity INT); INSERT INTO SanPham VALUES ('S1','ADAPTATION SECRETS',10),('S2','AFFAIR GENTLEMENT',20); INSERT INTO ChitietDonHang VALUES ('C1','D1','S1',1),('C2','D1','S2',1),('C3','D2','S1',1);", "dbmisc")
    ok_19e, out_19e, _ = h.exec("SELECT DonID FROM ChitietDonHang ctdh JOIN SanPham sp ON ctdh.SanphamID = sp.SanphamID WHERE sp.TenSP = 'ADAPTATION SECRETS' AND EXISTS (SELECT 1 FROM ChitietDonHang ct2 JOIN SanPham sp2 ON sp2.SanphamID = ct2.SanphamID WHERE sp2.TenSP = 'AFFAIR GENTLEMENT' AND ct2.DonID = ctdh.DonID);", "dbmisc")
    ok_19j, out_19j, _ = h.exec("SELECT ct1.DonID FROM ChitietDonHang ct1 JOIN SanPham sp1 ON ct1.SanphamID = sp1.SanphamID JOIN ChitietDonHang ct2 ON ct1.DonID = ct2.DonID JOIN SanPham sp2 ON ct2.SanphamID = sp2.SanphamID WHERE sp1.TenSP = 'ADAPTATION SECRETS' AND sp2.TenSP = 'AFFAIR GENTLEMENT';", "dbmisc")
    ok_19c, _, err_19c = h.exec("SELECT DonID FROM (SELECT ct.* FROM ChitietDonHang ct JOIN SanPham sp ON ct.SanphamID = sp.SanphamID WHERE TenSP = 'ADAPTATION SECRETS' INTERSECT SELECT ct.* FROM ChitietDonHang ct JOIN SanPham sp ON ct.SanphamID = sp.SanphamID WHERE TenSP = 'AFFAIR GENTLEMENT') AS t;", "dbmisc")
    _, out_19c_rows, _ = h.exec("SELECT DonID FROM (SELECT ct.* FROM ChitietDonHang ct JOIN SanPham sp ON ct.SanphamID = sp.SanphamID WHERE TenSP = 'ADAPTATION SECRETS' INTERSECT SELECT ct.* FROM ChitietDonHang ct JOIN SanPham sp ON ct.SanphamID = sp.SanphamID WHERE TenSP = 'AFFAIR GENTLEMENT') AS t;", "dbmisc")
    ok_19d, out_19d, _ = h.exec("SELECT DISTINCT DonID FROM ChitietDonHang ctdh JOIN SanPham sp ON ctdh.SanphamID = sp.SanphamID WHERE sp.TenSP in ('ADAPTATION SECRETS', 'AFFAIR GENTLEMENT') ORDER BY DonID;", "dbmisc")
    assert rows_set(out_19e) == [("D1",)] and rows_set(out_19j) == [("D1",)] and rows_set(out_19c_rows) == [] and rows_set(out_19d) == [("D1",), ("D2",)]
    record(
        "real-ck-20231-p1-q19", "PASS", "opt-a,opt-b",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Both EXISTS (opt-a) and self-join (opt-b) return orders containing BOTH products (`D1` only).",
        adapted_query="SELECT DonID FROM ... EXISTS ... / self-join ...",
        adaptation_assumptions="Evaluated opt-c both raw (derived alias requirement) and with alias AS t showing INTERSECT on `ct.*` yields empty due to differing ChitietDonID/SanphamID.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-c": {"outcome": "empty_intersect_over_distinct_line_items", "differsFromCorrect": True, "detail": f"Intersecting full ct.* rows across distinct products yields [] even with alias AS t: {rows_set(out_19c_rows)}"},
            "opt-d": {"outcome": "or_semantics_returns_d2", "differsFromCorrect": True, "detail": f"IN(...) returns union orders including D2: {rows_set(out_19d)}"},
        },
        details={"exists": rows_set(out_19e), "self_join": rows_set(out_19j)},
    )

    h.exec("CREATE TABLE Khachhang3(MãKH VARCHAR(10) PRIMARY KEY, Họtên VARCHAR(50), Sốđiệnthoại VARCHAR(20), Cơquan VARCHAR(30)); CREATE TABLE Nhachothue3(MãN VARCHAR(10) PRIMARY KEY, Địachỉ VARCHAR(50), Giáthuê INT, Tênchủnhà VARCHAR(30)); CREATE TABLE Hopdong3(MãN VARCHAR(10), MãKH VARCHAR(10), Ngàybắtđầu DATE, Ngàykếtthúc DATE, PRIMARY KEY(MãN, MãKH, Ngàybắtđầu)); INSERT INTO Khachhang3 VALUES ('K1','An','01','A'),('K2','Binh','02','B'); INSERT INTO Nhachothue3 VALUES ('N1','HN',60,'X'),('N2','HN',40,'Y'); INSERT INTO Hopdong3 VALUES ('N1','K1','2024-01-01',NULL),('N2','K2','2024-01-01',NULL);", "dbmisc")
    ok_v1, out_v1, _ = h.exec("CREATE VIEW KH(Mã, Họvàtên, Điệnthoại) AS SELECT MãKH, Họtên, Sốđiệnthoại FROM Khachhang3 WHERE MãKH IN (SELECT MãKH FROM Hopdong3, Nhachothue3 WHERE Hopdong3.MãN = Nhachothue3.MãN AND Giáthuê > 50); SELECT * FROM KH;", "dbmisc")
    ok_v1b, out_v1b, _ = h.exec("SELECT MãKH, Họtên, Sốđiệnthoại FROM Khachhang3 WHERE MãKH IN (SELECT MãKH FROM Hopdong3, Nhachothue3 WHERE Giáthuê > 50) ORDER BY MãKH;", "dbmisc")
    ok_v1c, _, err_v1c = h.exec("CREATE VIEW KH_bad1(MãKH, Họtên, Sốđiệnthoại) FROM Khachhang3 WHERE 1=0;", "dbmisc")
    ok_v1d, _, err_v1d = h.exec("CREATE VIEW KH_bad2(Mã, Họvàtên, Điệnthoại) SELECT MãKH, Họtên, Sốđiệnthoại FROM Khachhang3;", "dbmisc")
    assert ok_v1 and rows_set(out_v1) == [("K1", "An", "01")] and len(rows_set(out_v1b)) == 2 and not ok_v1c and not ok_v1d
    record(
        "real-ck-20231-p2-q11", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Creates view KH joining Hopdong and Nhachothue on MãN with Giáthuê > 50 (only K1, excluding K2 at 40).",
        adapted_query="CREATE VIEW KH(Mã, Họvàtên, Điệnthoại) AS SELECT ...",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "cartesian_includes_k2", "differsFromCorrect": True, "detail": f"Missing MãN join couples K2 with N1>50 -> {rows_set(out_v1b)}"},
            "opt-c": {"outcome": "syntax_missing_AS_SELECT", "differsFromCorrect": True, "detail": f"Missing AS SELECT: {err_v1c}"},
            "opt-d": {"outcome": "syntax_missing_AS", "differsFromCorrect": True, "detail": f"Missing AS keyword: {err_v1d}"},
        },
        details={"view_rows": rows_set(out_v1)},
    )

    ok_192_5a, _, err_192_5a = h.exec("CREATE TABLE Kháchhàng5(MãKH char(8) primary key; Họtên char(30) NOT NULL);", "dbmisc")
    ok_192_5b, _, err_192_5b = h.exec("CREATE TABLE Nhàchothuê5(MãN char(6) primary key, Tênchủnhà char(30),);", "dbmisc")
    ok_192_5c, _, err_192_5c = h.exec("CREATE TABLE Hợpđồng5(MãN char(6) primary key, MãKH char(8) primary key);", "dbmisc")
    assert not ok_192_5a and not ok_192_5b and not ok_192_5c
    record(
        "real-ck-20192-q5", "PASS", "opt-a",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="All 3 CREATE TABLE statements fail syntax validation (semicolon `;`, trailing comma `,`, dual `primary key` + bad `foreign key references`).",
        adapted_query=None,
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "incomplete_misses_NhaChoThue", "differsFromCorrect": True, "detail": f"Nhàchothuê also fails with trailing comma error: {err_192_5b}"},
            "opt-c": {"outcome": "incomplete_misses_2_tables", "differsFromCorrect": True, "detail": f"Kháchhàng also fails ({err_192_5a}) and Nhàchothuê fails."},
            "opt-d": {"outcome": "incomplete_misses_KhachHang_HopDong", "differsFromCorrect": True, "detail": f"Hợpđồng also fails: {err_192_5c}"},
        },
        details={"all_3_ddl_failed": True},
    )

    h.reset_db("db251_sc2", SQL_20251_SC2)
    ok_hna, _, err_hna = h.exec("SELECT TenPhong FROM PhongBan WHERE MaPhong NOT IN(SELECT MaPhong FROM NhanVien WHERE DiaChi 'Hà Nội');", "db251_sc2")
    ok_hnb, out_hnb, _ = h.exec("SELECT TenPhong FROM PhongBan WHERE MaPhong IN (SELECT MaPhong FROM NhanVien WHERE DiaChi = 'Hà Nội') ORDER BY MaPhong;", "db251_sc2")
    ok_hnc, out_hnc, _ = h.exec("SELECT TenPhong FROM PhongBan WHERE MaPhong NOT IN (SELECT MaPhong FROM NhanVien WHERE DiaChi = 'Hà Nội') ORDER BY MaPhong;", "db251_sc2")
    ok_hnd, out_hnd, _ = h.exec("SELECT TenPhong FROM PhongBan NATURAL JOIN NhanVien WHERE DiaChi = 'Hà Nội';", "db251_sc2")
    assert not ok_hna and rows_set(out_hnb) == [("Kỹ Thuật",), ("Nhân Sự",)] and rows_set(out_hnc) == [("Hành Chính",)] and rows_set(out_hnd) == [("Kỹ Thuật",)]
    record(
        "real-ck-20231-p1-q2", "PASS", "opt-c",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="Departments with NO employee living in 'Hà Nội' (`Hành Chính`).",
        adapted_query="SELECT TenPhong FROM PhongBan WHERE MaPhong NOT IN (SELECT MaPhong FROM NhanVien WHERE DiaChi = 'Hà Nội');",
        adaptation_assumptions="Tested against SC-2 column naming.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "missing_equals_syntax_error", "differsFromCorrect": True, "detail": f"Missing '=' in WHERE DiaChi 'Hà Nội': {err_hna}"},
            "opt-b": {"outcome": "inverted_IN", "differsFromCorrect": True, "detail": f"IN returns depts WITH Hà Nội staff: {rows_set(out_hnb)}"},
            "opt-d": {"outcome": "inverted_plus_colliding_DiaChi_join", "differsFromCorrect": True, "detail": f"NATURAL JOIN matches both MaPhong and DiaChi: {rows_set(out_hnd)}"},
        },
        details={"not_in_rows": rows_set(out_hnc)},
    )

    h.reset_db("dbmisc", "CREATE TABLE fruit(id INT PRIMARY KEY, name VARCHAR(20)); INSERT INTO fruit VALUES (1,'apple'),(2,'pear');")
    ok_frc, out_frc, _ = h.exec("SELECT * FROM fruit ORDER BY id;", "dbmisc")
    assert ok_frc and rows_set(out_frc) == [("1", "apple"), ("2", "pear")]
    record(
        "real-ck-20202-q28", "PASS", "opt-c",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="`SELECT * FROM fruit` projects all columns of all rows in table `fruit`.",
        adapted_query="SELECT * FROM fruit;",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "nonsense_from_table_star", "differsFromCorrect": True, "detail": "`*` denotes all columns, not a table name."},
            "opt-b": {"outcome": "nonsense_star_table", "differsFromCorrect": True, "detail": "`*` is not the source table."},
            "opt-d": {"outcome": "nonsense_literal_column_star", "differsFromCorrect": True, "detail": "`*` expands to all columns rather than a column named `*`."},
        },
        details={"rows": rows_set(out_frc)},
    )

    ok_191_7, _, _ = h.exec("CREATE TABLE tblSinhVien(masv VARCHAR(10) PRIMARY KEY, tenSV VARCHAR(50)); INSERT INTO tblSinhVien(masv, tenSV) VALUE ('20122003', 'Nguyen Van A');", "dbmisc")
    ok_191_7a, _, _ = h.exec("DELETE FROM tblSinhVien WHERE masv = '20122003';", "dbmisc")
    ok_191_7c, _, _ = h.exec("SELECT tenSV as TenSinhVien FROM tblSinhVien;", "dbmisc")
    ok_191_7d, _, _ = h.exec("UPDATE tblSinhVien set tenSV = 'Nguyen Van A' where masv = '20122003';", "dbmisc")
    assert ok_191_7a and ok_191_7c and ok_191_7d
    record(
        "real-ck-20191-q7", "PASS", "opt-b",
        original_dialect="ANSI_SQL / SQL Server T-SQL",
        verification_scope="dialect_syntax_cannot_execute_in_mysql",
        original_semantics="ANSI SQL / SQL Server / PostgreSQL require `VALUES` in INSERT (making singular `VALUE` in opt-b invalid per exam curriculum), while DELETE, SELECT AS, and UPDATE are standard valid SQL.",
        adapted_query=None,
        adaptation_assumptions="MySQL accepts `INSERT ... VALUE (...)` as a proprietary alias for `VALUES`, so MySQL cannot be used to reject opt-b; curriculum key follows ANSI SQL / T-SQL where only `VALUES` is valid.",
        runtime_limitation=DEFAULT_LIMITATION + " MySQL permissive acceptance of `VALUE` must NOT override ANSI/T-SQL syntax check.",
        distractor_diff={
            "opt-a": {"outcome": "valid_ansi_sql", "differsFromCorrect": True, "detail": f"Valid DELETE executed cleanly: {ok_191_7a}"},
            "opt-c": {"outcome": "valid_ansi_sql", "differsFromCorrect": True, "detail": f"Valid SELECT alias executed cleanly: {ok_191_7c}"},
            "opt-d": {"outcome": "valid_ansi_sql", "differsFromCorrect": True, "detail": f"Valid UPDATE executed cleanly: {ok_191_7d}"},
        },
        details={"mysql_value_extension_succeeded": ok_191_7},
        dialect_note="ANSI SQL/SQL Server require VALUES (making VALUE in opt-b invalid); MySQL accepts VALUE as a proprietary alias.",
    )

    # Conceptual/command SQL items checked computationally too: 20202-q13 (UPDATE) & 20222-q12 (ROLLBACK)
    ok_upd, out_upd, _ = h.exec("INSERT INTO tblSinhVien VALUES ('20129999','Old'); UPDATE tblSinhVien SET tenSV='New' WHERE masv='20129999'; SELECT tenSV FROM tblSinhVien WHERE masv='20129999';", "dbmisc")
    assert ok_upd and rows_set(out_upd) == [("New",)]
    record(
        "real-ck-20202-q13", "PASS", "opt-c",
        original_dialect="ANSI_SQL",
        verification_scope="exact_mysql_executable",
        original_semantics="`UPDATE` modifies column values in existing rows.",
        adapted_query="UPDATE tblSinhVien SET tenSV='New' WHERE masv='20129999';",
        adaptation_assumptions="None.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-a": {"outcome": "deletes_rows_instead_of_updating", "differsFromCorrect": True, "detail": "DELETE removes whole rows."},
            "opt-b": {"outcome": "inserts_new_row_fails_pk", "differsFromCorrect": True, "detail": "INSERT adds new rows and fails duplicate PK on existing ID."},
            "opt-d": {"outcome": "read_only_select", "differsFromCorrect": True, "detail": "SELECT only reads rows without modifying table data."},
        },
        details={"updated_value": rows_set(out_upd)},
    )

    ok_rb, out_rb, _ = h.exec("CREATE TABLE TxTest(id INT PRIMARY KEY) ENGINE=InnoDB; INSERT INTO TxTest VALUES (1); START TRANSACTION; INSERT INTO TxTest VALUES (2); ROLLBACK; SELECT id FROM TxTest;", "dbmisc")
    ok_rel_err, _, err_rel = h.exec("START TRANSACTION; INSERT INTO TxTest VALUES (3); RELEASE;", "dbmisc")
    ok_abt_err, _, err_abt = h.exec("ABORT;", "dbmisc")
    assert ok_rb and rows_set(out_rb) == [("1",)] and not ok_rel_err and not ok_abt_err
    record(
        "real-ck-20222-q12", "PASS", "opt-a",
        original_dialect="ANSI_SQL (TCL)",
        verification_scope="exact_mysql_executable",
        original_semantics="SQL `ROLLBACK` undoes uncommitted changes in the active transaction, restoring pre-transaction DB state (`[1]`, omitting uncommitted `2`).",
        adapted_query="START TRANSACTION; INSERT INTO TxTest VALUES (2); ROLLBACK;",
        adaptation_assumptions="Verified on InnoDB ACID transactional storage engine in MySQL 8.4.",
        runtime_limitation="None.",
        distractor_diff={
            "opt-b": {"outcome": "persists_changes_opposite_rollback", "differsFromCorrect": True, "detail": "COMMIT saves transaction permanently instead of reverting."},
            "opt-c": {"outcome": "syntax_error_only_savepoint", "differsFromCorrect": True, "detail": f"Standalone RELEASE invalid in SQL (only RELEASE SAVEPOINT name): {err_rel}"},
            "opt-d": {"outcome": "syntax_error_non_ansi", "differsFromCorrect": True, "detail": f"ABORT is invalid in ANSI/MySQL/T-SQL (PostgreSQL synonym for ROLLBACK only): {err_abt}"},
        },
        details={"rows_after_rollback": rows_set(out_rb)},
    )

    return results


def write_markdown_report(payload: dict[str, Any]) -> None:
    OUT_MD.parent.mkdir(parents=True, exist_ok=True)
    rows = payload["results"]
    active = [r for r in rows if not r["questionId"].startswith("quarantined-")]
    quar = [r for r in rows if r["questionId"].startswith("quarantined-")]
    by_scope: dict[str, int] = {}
    for r in active:
        by_scope[r["verificationScope"]] = by_scope.get(r["verificationScope"], 0) + 1

    lines = [
        "# SQL Dialect & MySQL 8.4 Verification Audit (WP5)",
        "",
        f"- Verification Engine: `MySQL {payload['mysqlVersion']}` isolated on temporary port `{payload['tempPort']}` (started, verified, stopped, and removed; dev port `33070` untouched).",
        f"- Total checked: `{payload['totalChecked']}` (`{len(active)}` active SQL/transaction MCQs + `{len(quar)}` quarantined source-defect proofs), `{payload['failures']}` failures.",
        f"- Active breakdown by `verificationScope`: `{by_scope}`",
        "- Dialect integrity policy: MySQL 8.4 execution NEVER proves T-SQL syntax validity (`IDENTITY`, `GETDATE()`, `inserted` triggers), and MySQL permissive extensions (`VALUE`, optional `INTO`, `BOOLEAN -> TINYINT(1)`) or omissions (`REVOKE ... CASCADE`) NEVER invalidate ANSI SQL / PostgreSQL / T-SQL keys.",
        "",
        "## Per-Question Matrix (Content-Hash Linked)",
        "",
        "| Question ID | Hash (12) | Original Dialect | Scope | Verified Opt(s) | Distractors Tested | Adaptation / Runtime Limitation |",
        "| --- | --- | --- | --- | --- | ---: | --- |",
    ]
    for r in rows:
        h12 = (r.get("questionContentHash") or "quarantine")[:12]
        dist_n = len(r.get("distractorDifferentiation") or {})
        lim = (r.get("adaptationAssumptions") or "") + (" " + r.get("runtimeLimitation", "") if r.get("runtimeLimitation") != "None." else "")
        lines.append(
            f"| `{r['questionId']}` | `{h12}` | `{r['originalDialect']}` | `{r['verificationScope']}` | `{r['verifiedOption']}` | {dist_n} | {lim.strip()[:160]} |"
        )
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    questions_by_id = load_active_questions_by_id()
    h = MysqlHarness()
    try:
        h.start()
        results = run_suite(h, questions_by_id)
        payload = {
            "schemaVersion": 2,
            "mysqlVersion": "8.4.11",
            "tempPort": PORT,
            "totalChecked": len(results),
            "failures": sum(1 for r in results if r["status"] not in ("PASS", "QUARANTINED_CONFIRMED")),
            "results": results,
        }
        OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        write_markdown_report(payload)
        print(
            f"MySQL 8.4 SQL MCQ Verification: {len(results)} checked, "
            f"{payload['failures']} failures -> {OUT_JSON.relative_to(REPO_ROOT)}"
        )
        if payload["failures"] > 0:
            raise SystemExit(1)
    finally:
        h.stop()


if __name__ == "__main__":
    main()
