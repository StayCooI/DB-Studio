#!/usr/bin/env python3
"""
Unit tests verifying that both independent_final_audit.py and independent_fd_audit.py
are strictly fail-closed across all 91 GK2 + 278 Final Theory MCQs:
- Null independent computations without valid conceptual review NEVER produce PASS/VERIFIED.
- Unsupported/unhandled comparators NEVER produce PASS/VERIFIED.
- Incomplete, contradictory, or hash-stale conceptual/MySQL reviews NEVER produce PASS/VERIFIED.
- Tampered answers, prompts, options, and broken invariants fail closed.
"""
import copy
import json
import sys
import unittest
from pathlib import Path

AUDIT_DIR = Path(__file__).resolve().parent
ROOT = AUDIT_DIR.parents[1]
sys.path.insert(0, str(AUDIT_DIR))

import independent_fd_audit as fd_audit  # noqa: E402
import independent_final_audit as fin_audit  # noqa: E402


class FailClosedAuditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fin_idx = json.loads((ROOT / "data/questions/final/index.json").read_text(encoding="utf-8"))
        cls.final_by_id = {}
        for f in fin_idx["batches"]:
            for q in json.loads((ROOT / "data/questions/final" / f["file"]).read_text(encoding="utf-8")):
                cls.final_by_id[q["id"]] = q

        ch4_idx = json.loads((ROOT / "data/questions/ch4/index.json").read_text(encoding="utf-8"))
        cls.gk2_by_id = {}
        for f in ch4_idx["batches"]:
            for q in json.loads((ROOT / "data/questions/ch4" / f["file"]).read_text(encoding="utf-8")):
                cls.gk2_by_id[q["id"]] = (f["file"], q)

        raw_rev = json.loads((AUDIT_DIR / "final_conceptual_reviews.json").read_text(encoding="utf-8"))
        cls.conceptual_reviews = raw_rev if isinstance(raw_rev, dict) else {r["questionId"]: r for r in raw_rev}

    def test_null_computation_without_review_fails_closed(self):
        stored = {
            "id": "synthetic-unknown-conceptual-999",
            "chapterId": "ch1-2",
            "type": "single_choice",
            "prompt": "Câu hỏi giả lập không có evaluator tự động.",
            "options": [
                {"id": "opt-a", "text": "Phương án A"},
                {"id": "opt-b", "text": "Phương án B"},
            ],
            "answer": {"correctOptionId": "opt-a"},
        }
        blind = {k: stored[k] for k in ("id", "chapterId", "type", "prompt", "options")}
        self.assertIsNone(fin_audit.eval_blind_question(blind))
        res = fin_audit.evaluate_final_question(blind, stored, conceptual_reviews={})
        self.assertEqual(res["automatedStatus"], "UNSUPPORTED_VERIFICATION")
        self.assertEqual(res["finalStatus"], "UNSUPPORTED_VERIFICATION")
        self.assertFalse(res["comparatorExecuted"])
        self.assertFalse(res["storedMatch"])

    def test_incomplete_conceptual_review_is_needs_review_not_verified(self):
        stored = copy.deepcopy(self.final_by_id["final-auth-ch12-01"])
        blind = {
            "id": stored["id"],
            "chapterId": stored["chapterId"],
            "type": stored["type"],
            "prompt": stored["prompt"],
            "tableData": stored.get("tableData"),
            "options": stored.get("options"),
        }
        bad_rev = {
            stored["id"]: {
                "questionContentHash": fin_audit.compute_question_content_hash(stored),
                "reviewMethod": "substantiated_conceptual_review",
                "independentConclusion": "Đúng theo slide.",
                "sourceCitation": "Slide C1",
                "ambiguityCheck": "Khong mo ho.",
                "applicabilityConditions": "Ap dung kien truc 3 muc ANSI-SPARC.",
                "exceptions": "Khong co ngoai le.",
                "optionAnalysis": {"opt-a": "Thieu cac phuong an con lai"},
                "independentOptionId": stored["answer"]["correctOptionId"],
            }
        }
        res = fin_audit.evaluate_final_question(blind, stored, conceptual_reviews=bad_rev)
        self.assertEqual(res["finalStatus"], "NEEDS_REVIEW")
        self.assertFalse(res["storedMatch"])

        missing_cond = copy.deepcopy(self.conceptual_reviews)
        missing_cond[stored["id"]] = dict(missing_cond[stored["id"]])
        del missing_cond[stored["id"]]["applicabilityConditions"]
        res_missing_cond = fin_audit.evaluate_final_question(blind, stored, conceptual_reviews=missing_cond)
        self.assertEqual(res_missing_cond["finalStatus"], "NEEDS_REVIEW")

        ok_rev = fin_audit.evaluate_final_question(blind, stored, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(ok_rev["automatedStatus"], "UNSUPPORTED_VERIFICATION")
        self.assertEqual(ok_rev["finalStatus"], "VERIFIED_CONCEPTUAL_REVIEW")
        self.assertNotEqual(ok_rev["finalStatus"], "VERIFIED_COMPUTATIONAL")

    def test_contradictory_conceptual_review_is_mismatch(self):
        stored = copy.deepcopy(self.final_by_id["final-auth-ch12-01"])
        blind = {
            "id": stored["id"],
            "chapterId": stored["chapterId"],
            "type": stored["type"],
            "prompt": stored["prompt"],
            "tableData": stored.get("tableData"),
            "options": stored.get("options"),
        }
        wrong_opt = next(o["id"] for o in stored["options"] if o["id"] != stored["answer"]["correctOptionId"])
        rev = copy.deepcopy(self.conceptual_reviews[stored["id"]])
        rev["independentOptionId"] = wrong_opt
        res = fin_audit.evaluate_final_question(blind, stored, conceptual_reviews={stored["id"]: rev})
        self.assertEqual(res["finalStatus"], "MISMATCH")
        self.assertFalse(res["storedMatch"])

    def test_unsupported_comparator_even_with_non_null_eval_fails_closed(self):
        # Monkeypatch eval_blind_question via comparator directly on fake non-null result
        comp_executed, match, note = fin_audit._run_computational_comparator(
            "non-existent-qid",
            {"type": "numeric", "answer": {"expected": 42}},
            {"value": 42},
        )
        self.assertFalse(comp_executed)
        self.assertFalse(match)
        self.assertIn("No explicit comparator", note)

    def test_mutated_final_auth_ch5_22_caught_as_mismatch(self):
        stored = copy.deepcopy(self.final_by_id["final-auth-ch5-22"])
        blind = {
            "id": stored["id"],
            "chapterId": stored["chapterId"],
            "type": stored["type"],
            "prompt": stored["prompt"],
            "tableData": stored.get("tableData"),
            "options": stored.get("options"),
        }
        # Genuine item must pass
        ok_res = fin_audit.evaluate_final_question(blind, stored, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(ok_res["finalStatus"], "VERIFIED_COMPUTATIONAL")
        self.assertTrue(ok_res["comparatorExecuted"])
        self.assertTrue(ok_res["storedMatch"])

        # 1) Mutate cardinality number 20.000 -> 99.999 inside the stored correct option text
        mutated_txt = copy.deepcopy(stored)
        corr_id = mutated_txt["answer"]["correctOptionId"]
        for opt in mutated_txt["options"]:
            if opt["id"] == corr_id:
                opt["text"] = opt["text"].replace("20.000", "99.999")
        bad_txt_res = fin_audit.evaluate_final_question(blind, mutated_txt, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(bad_txt_res["finalStatus"], "MISMATCH")
        self.assertTrue(bad_txt_res["comparatorExecuted"])
        self.assertFalse(bad_txt_res["storedMatch"])

        # 2) Swap correctOptionId to a wrong option
        mutated_opt = copy.deepcopy(stored)
        mutated_opt["answer"]["correctOptionId"] = next(
            o["id"] for o in stored["options"] if o["id"] != corr_id
        )
        bad_opt_res = fin_audit.evaluate_final_question(blind, mutated_opt, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(bad_opt_res["finalStatus"], "MISMATCH")
        self.assertTrue(bad_opt_res["comparatorExecuted"])
        self.assertFalse(bad_opt_res["storedMatch"])

    def test_mutated_real_ck_20252_q1_caught_as_mismatch(self):
        stored = copy.deepcopy(self.final_by_id["real-ck-20252-q1"])
        blind = {
            "id": stored["id"],
            "chapterId": stored["chapterId"],
            "type": stored["type"],
            "prompt": stored["prompt"],
            "tableData": stored.get("tableData"),
            "options": stored.get("options"),
        }
        mutated = copy.deepcopy(stored)
        mutated["answer"]["correctOptionId"] = next(
            o["id"] for o in stored["options"] if o["id"] != stored["answer"]["correctOptionId"]
        )
        res = fin_audit.evaluate_final_question(blind, mutated, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(res["finalStatus"], "MISMATCH")
        self.assertTrue(res["comparatorExecuted"])
        self.assertFalse(res["storedMatch"])

    def test_mutated_real_ck_20252_q14_mysql_caught_as_mismatch(self):
        stored = copy.deepcopy(self.final_by_id["real-ck-20252-q14"])
        blind = {
            "id": stored["id"],
            "chapterId": stored["chapterId"],
            "type": stored["type"],
            "prompt": stored["prompt"],
            "tableData": stored.get("tableData"),
            "options": stored.get("options"),
        }
        mutated = copy.deepcopy(stored)
        mutated["answer"]["correctOptionId"] = next(
            o["id"] for o in stored["options"] if o["id"] != stored["answer"]["correctOptionId"]
        )
        res = fin_audit.evaluate_final_question(blind, mutated, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(res["finalStatus"], "MISMATCH")
        self.assertTrue(res["comparatorExecuted"])
        self.assertFalse(res["storedMatch"])

    def test_stale_question_content_hash_fails_closed_for_mysql_and_conceptual(self):
        # 1) Mutate prompt/option of conceptual-review item -> stale questionContentHash -> NEEDS_REVIEW
        conc_orig = copy.deepcopy(self.final_by_id["final-auth-ch12-01"])
        conc_mutated = copy.deepcopy(conc_orig)
        conc_mutated["prompt"] = conc_orig["prompt"] + " (sửa nội dung chưa re-audit)"
        conc_blind = {
            "id": conc_mutated["id"],
            "chapterId": conc_mutated["chapterId"],
            "type": conc_mutated["type"],
            "prompt": conc_mutated["prompt"],
            "tableData": conc_mutated.get("tableData"),
            "options": conc_mutated.get("options"),
        }
        conc_res = fin_audit.evaluate_final_question(conc_blind, conc_mutated, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(conc_res["finalStatus"], "NEEDS_REVIEW")
        self.assertIn("questionContentHash", conc_res["note"])
        self.assertFalse(conc_res["storedMatch"])

        # 2) Mutate SQL option text on MySQL-verified item -> stale ledger hash -> MISMATCH
        sql_orig = copy.deepcopy(self.final_by_id["real-ck-20252-q14"])
        sql_mutated = copy.deepcopy(sql_orig)
        sql_mutated["options"][0]["text"] = "SELECT 1;"
        sql_blind = {
            "id": sql_mutated["id"],
            "chapterId": sql_mutated["chapterId"],
            "type": sql_mutated["type"],
            "prompt": sql_mutated["prompt"],
            "tableData": sql_mutated.get("tableData"),
            "options": sql_mutated.get("options"),
        }
        sql_res = fin_audit.evaluate_final_question(sql_blind, sql_mutated, conceptual_reviews=self.conceptual_reviews)
        self.assertEqual(sql_res["finalStatus"], "MISMATCH")
        self.assertTrue(sql_res["comparatorExecuted"])
        self.assertIn("content-hash mismatch", sql_res["note"])
        self.assertFalse(sql_res["storedMatch"])

    def test_injected_non_mcq_fails_bank_invariants(self):
        bad_q = copy.deepcopy(self.final_by_id["real-ck-20252-q1"])
        bad_q["id"] = "injected-non-mcq-test"
        bad_q["type"] = "numeric_answer"
        errs = fin_audit.validate_bank_invariants([bad_q])
        self.assertTrue(any("invalid non-MCQ type" in e for e in errs))

    def test_broken_visual_and_topic_refs_fail_bank_invariants(self):
        bad_q = copy.deepcopy(self.final_by_id["real-ck-20252-q1"])
        bad_q["topicIds"] = ["k-does-not-exist"]
        bad_q["visualAssetIds"] = ["vis-does-not-exist"]
        bad_q["sharedContextId"] = "ctx-missing"
        errs = fin_audit.validate_bank_invariants([bad_q])
        self.assertTrue(any("unknown topicId" in e for e in errs))
        self.assertTrue(any("unknown visualAssetId" in e for e in errs))
        self.assertTrue(any("unknown sharedContextId" in e for e in errs))

    def test_gk2_unhandled_type_and_qid_fail_closed(self):
        _, sample_mc = self.gk2_by_id["ch4-moodle-ck-2020-q17"]
        unknown_qid = copy.deepcopy(sample_mc)
        unknown_qid["id"] = "ch4-unknown-id-999"
        res_unknown = fd_audit.evaluate_gk2_question(unknown_qid, "test.json")
        self.assertEqual(res_unknown["status"], "UNSUPPORTED_VERIFICATION")
        self.assertFalse(res_unknown["comparatorExecuted"])
        self.assertFalse(res_unknown["storedMatch"])

        bad_type = copy.deepcopy(sample_mc)
        bad_type["type"] = "unsupported_type_xyz"
        res_bad_type = fd_audit.evaluate_gk2_question(bad_type, "test.json")
        self.assertEqual(res_bad_type["status"], "UNSUPPORTED_VERIFICATION")
        self.assertFalse(res_bad_type["comparatorExecuted"])

    def test_mutated_ch4_slide_c4_b10b_caught_as_mismatch(self):
        batch_file, orig = self.gk2_by_id["ch4-slide-c4-b10b"]
        ok_res = fd_audit.evaluate_gk2_question(copy.deepcopy(orig), batch_file)
        self.assertEqual(ok_res["status"], "VERIFIED")
        self.assertTrue(ok_res["comparatorExecuted"])
        self.assertTrue(ok_res["storedMatch"])

        # Mutate decomposition to drop r4 so it loses coverage & lossless/dep-pres
        mutated = copy.deepcopy(orig)
        mutated["answer"]["finalSummary"] = "r1(A, B), r2(C, D), r3(E, G)"
        bad_res = fd_audit.evaluate_gk2_question(mutated, batch_file)
        self.assertEqual(bad_res["status"], "MISMATCH")
        self.assertTrue(bad_res["comparatorExecuted"])
        self.assertFalse(bad_res["storedMatch"])

    def test_full_bank_parity_counts(self):
        gk2_results = [fd_audit.evaluate_gk2_question(q, bf) for bf, q in self.gk2_by_id.values()]
        self.assertEqual(len(gk2_results), 91)
        self.assertTrue(all(r["status"] == "VERIFIED" and r["comparatorExecuted"] and r["storedMatch"] for r in gk2_results))

        fin_results = []
        for st in self.final_by_id.values():
            blind = {
                "id": st["id"],
                "chapterId": st["chapterId"],
                "type": st["type"],
                "prompt": st["prompt"],
                "tableData": st.get("tableData"),
                "options": st.get("options"),
            }
            fin_results.append(fin_audit.evaluate_final_question(blind, st, conceptual_reviews=self.conceptual_reviews))
        self.assertEqual(len(fin_results), 278)
        comp_cnt = sum(1 for r in fin_results if r["finalStatus"] == "VERIFIED_COMPUTATIONAL")
        conc_cnt = sum(1 for r in fin_results if r["finalStatus"] == "VERIFIED_CONCEPTUAL_REVIEW")
        self.assertEqual(comp_cnt, 160)
        self.assertEqual(conc_cnt, 118)
        self.assertEqual(fin_audit.validate_bank_invariants(list(self.final_by_id.values())), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
