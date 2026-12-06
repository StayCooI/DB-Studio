#!/usr/bin/env python3
"""Audit all 278 SQL questions and emit _extracted/SQL-GRADING-COVERAGE-MATRIX.csv."""

import csv
import glob
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / 'data' / 'sql'
OUT_DIR = ROOT / '_extracted'
OUT_CSV = OUT_DIR / 'SQL-GRADING-COVERAGE-MATRIX.csv'

MIXED_DIAGRAM_IDS = {'qlns-20252-q1', 'dkh-20242-a1', 'rr-20242-a1', 'lab-ege-a1'}
INSUFFICIENT_SOURCE_IDS = {'sample-qlda-b2'}
DEMO_FIXTURE_IDS = {'demo-sql-q1', 'demo-sql-q2'}

GENUINE_SELF_CHECK_REASONS = {
    'gk20212-lms-a': 'Pure ER diagram drawing and schema translation without machine-gradable DDL deliverable',
    'gk20212-bs-a': 'Pure ER diagram drawing and schema translation without machine-gradable DDL deliverable',
    'gk20212-bs-c9': 'OS/SSMS local disk backup command on Windows drive D: not applicable inside isolated sandbox',
    'lab4-a-9': 'Open-ended bundle of 16 stored procedures mirroring earlier views with unspecified names/signatures',
    'lab4-a-10': 'Open-ended CRUD procedure bundle across arbitrary tables with unspecified parameter conventions',
    'lab4-b-3': 'Message-output / PRINT adaptation without deterministic table state or SIGNAL rejection rule',
    'lab4-b-9': 'Multi-mode warning/abort trigger adaptation relying on client PRINT feedback for option c',
    'lab4-b-10': 'Message-output trigger adaptation without deterministic table mutation check',
}


def dependency_contract(q: dict) -> str:
    ds = q.get('datasetId') or ''
    gm = q.get('gradingMode') or ''
    if q.get('constraintSpec') or gm == 'schema' and 'no-check' in ds:
        return 'independent_seeded_no_check_fixture'
    if gm == 'schema' and 'empty' in ds:
        return 'independent_empty_sandbox'
    if gm == 'state' or 'schema-only' in ds:
        return 'independent_schema_fixture_state_check'
    if gm == 'behavior':
        if q.get('viewSpec'):
            return 'independent_seeded_view_fixture'
        if q.get('procedureSpec'):
            return 'independent_seeded_procedure_fixture'
        if q.get('triggerSpec'):
            return 'independent_seeded_trigger_fixture'
        return 'independent_seeded_behavior_fixture'
    return 'independent_seeded_plus_edge_fixture'


def classify_question(filename: str, q: dict) -> dict:
    qid = q['id']
    gm = q.get('gradingMode') or ''
    tcs = q.get('testCaseIds') or []
    ds = q.get('datasetId') or ''

    if qid in DEMO_FIXTURE_IDS:
        return {
            'beforeStatus': 'self_check',
            'afterStatus': 'non_official_fixture',
            'classification': 'unsupported_verification',
            'reason': 'Demo/phase1 UI fixture without grader testCaseIds; excluded from official mock/grading bank',
        }

    if qid in MIXED_DIAGRAM_IDS:
        return {
            'beforeStatus': 'self_check (SQL result hidden behind flat Self-Check)',
            'afterStatus': 'mixed_sql_passed / mixed_sql_failed (MySQL auto-check + manual diagram check)',
            'classification': 'mixed_auto_manual',
            'reason': 'Automated MySQL 8.4 checks validate tables, columns, compatible types, PKs and FKs; graphical ER diagram part remains manual self-check with undivided points',
        }

    if qid in INSUFFICIENT_SOURCE_IDS:
        return {
            'beforeStatus': 'self_check',
            'afterStatus': 'self_check',
            'classification': 'insufficient_source_data',
            'reason': 'Original PDF missing address column on NHANVIEN; intentionally preserved as Self-Check without fabricating source data',
        }

    if len(tcs) == 0:
        reason = GENUINE_SELF_CHECK_REASONS.get(
            qid,
            'No deterministic MySQL testCaseIds configured; genuine manual/rubric self-check',
        )
        return {
            'beforeStatus': 'self_check',
            'afterStatus': 'self_check',
            'classification': 'genuine_self_check',
            'reason': reason,
        }

    return {
        'beforeStatus': 'graded',
        'afterStatus': 'graded',
        'classification': 'fully_auto_gradable',
        'reason': f'Deterministic MySQL 8.4 {gm} grading with {len(tcs)} test case(s) on {ds}',
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    rows = []
    class_counts = Counter()
    mode_counts = Counter()

    for path in sorted(DATA_DIR.glob('*.json')):
        if path.name == 'sql-patterns.json':
            continue
        data = json.loads(path.read_text(encoding='utf-8'))
        for q in data:
            c = classify_question(path.name, q)
            class_counts[c['classification']] += 1
            mode_counts[q.get('gradingMode') or 'unknown'] += 1
            rows.append({
                'questionId': q['id'],
                'sourceFile': path.name,
                'section': q.get('section') or '',
                'points': '' if q.get('points') is None else q.get('points'),
                'gradingMode': q.get('gradingMode') or '',
                'testCaseCount': len(q.get('testCaseIds') or []),
                'beforeStatus': c['beforeStatus'],
                'afterStatus': c['afterStatus'],
                'classification': c['classification'],
                'datasetId': q.get('datasetId') or '',
                'dependencyContract': dependency_contract(q),
                'reason': c['reason'],
            })

    with OUT_CSV.open('w', newline='', encoding='utf-8') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    print(f'Wrote {len(rows)} SQL items to {OUT_CSV}')
    print('Classifications:', dict(class_counts))
    print('Grading modes:', dict(mode_counts))


if __name__ == '__main__':
    main()
