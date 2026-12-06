#!/usr/bin/env python3
"""
Fail-closed independent Python FD reference solver & auditor for all 91 GK2 Ch.4 questions.
Zero dependency on TypeScript `src/engine/fd/`.
A question is marked `VERIFIED` ONLY when an independent computation runs AND its comparator
explicitly confirms parity with the stored answer. Null results or unhandled types/IDs fail
closed as `UNSUPPORTED_VERIFICATION`.
"""
import itertools
import json
import os
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT_DIR = ROOT / "_extracted" / "handover-v1.0.0-final-polish" / "verification"


def closure(attrs, fds):
    res = set(attrs)
    changed = True
    while changed:
        changed = False
        for lhs, rhs in fds:
            if lhs.issubset(res) and not rhs.issubset(res):
                res |= rhs
                changed = True
    return frozenset(res)


def all_candidate_keys(U, fds):
    U = frozenset(U)
    lhs_all = set().union(*(l for l, _ in fds)) if fds else set()
    rhs_all = set().union(*(r for _, r in fds)) if fds else set()
    tn = U - rhs_all
    tg = lhs_all & rhs_all
    td = rhs_all - lhs_all
    if closure(tn, fds) == U:
        return [tn], tn, td, tg
    keys = []
    tg_list = sorted(tg)
    for k in range(1, len(tg_list) + 1):
        for comb in itertools.combinations(tg_list, k):
            cand = tn | frozenset(comb)
            if any(ex.issubset(cand) for ex in keys):
                continue
            if closure(cand, fds) == U:
                keys.append(cand)
    if len(U) <= 11:
        bf_keys = []
        u_list = sorted(U)
        for k in range(1, len(u_list) + 1):
            for comb in itertools.combinations(u_list, k):
                cand = frozenset(comb)
                if any(ex.issubset(cand) for ex in bf_keys):
                    continue
                if closure(cand, fds) == U:
                    bf_keys.append(cand)
        assert set(keys) == set(bf_keys), f"TN/TG mismatch vs brute force: {keys} vs {bf_keys}"
    return keys, tn, td, tg


def normal_form(U, fds):
    U = frozenset(U)
    keys, _, _, _ = all_candidate_keys(U, fds)
    primes = set().union(*keys) if keys else set()
    s_fds = [(l, frozenset([a])) for l, r in fds for a in r if a not in l]
    is_2nf = True
    for k in keys:
        for sz in range(1, len(k)):
            for sub in itertools.combinations(k, sz):
                cl = closure(sub, fds)
                if any(a not in primes and a not in sub for a in cl):
                    is_2nf = False
                    break
            if not is_2nf:
                break
        if not is_2nf:
            break
    is_3nf = is_2nf and all(
        any(k.issubset(l) for k in keys) or (next(iter(r)) in primes)
        for l, r in s_fds
    )
    is_bcnf = is_3nf and all(
        any(k.issubset(l) for k in keys) for l, r in s_fds
    )
    return ("BCNF" if is_bcnf else "3NF" if is_3nf else "2NF" if is_2nf else "1NF"), keys


def chase_lossless(U, fds, decomp):
    U_list = sorted(U)
    rows = [
        {a: (f"a:{a}" if a in set(rel) else f"b:{ri}:{a}") for a in U_list}
        for ri, rel in enumerate(decomp)
    ]
    changed = True
    while changed:
        changed = False
        for lhs, rhs in fds:
            groups: dict[tuple[str, ...], list[int]] = {}
            for ri, row in enumerate(rows):
                groups.setdefault(tuple(row[a] for a in sorted(lhs)), []).append(ri)
            for ris in groups.values():
                if len(ris) < 2:
                    continue
                for a in rhs:
                    vals = [rows[ri][a] for ri in ris]
                    if len(set(vals)) == 1:
                        continue
                    dist = [v for v in vals if v.startswith("a:")]
                    target = dist[0] if dist else min(vals)
                    for ri in ris:
                        if rows[ri][a] != target:
                            rows[ri][a] = target
                            changed = True
        if any(all(row[a].startswith("a:") for a in U_list) for row in rows):
            all_a_rows = [
                ri + 1 for ri, row in enumerate(rows)
                if all(row[a].startswith("a:") for a in U_list)
            ]
            return True, all_a_rows
    all_a_rows = [
        ri + 1 for ri, row in enumerate(rows)
        if all(row[a].startswith("a:") for a in U_list)
    ]
    return bool(all_a_rows), all_a_rows


def is_dep_preserving(U, fds, decomp):
    dsets = [frozenset(r) for r in decomp]
    missing = []
    for lhs, rhs in fds:
        res = set(lhs)
        changed = True
        while changed:
            changed = False
            for ri in dsets:
                t = closure(res & ri, fds) & ri
                if not t.issubset(res):
                    res |= t
                    changed = True
        if not rhs.issubset(res):
            missing.append((lhs, rhs))
    return len(missing) == 0, missing


def project_fds(U, fds, S):
    S = frozenset(S)
    res = []
    S_list = sorted(S)
    for k in range(1, len(S_list)):
        for comb in itertools.combinations(S_list, k):
            X = frozenset(comb)
            cl = (closure(X, fds) & S) - X
            if cl:
                res.append((X, cl))
    return res


def fds_equiv(f1, f2):
    return all(r.issubset(closure(l, f2)) for l, r in f1) and all(
        r.issubset(closure(l, f1)) for l, r in f2
    )


def is_minimal_cover(fds):
    if any(len(r) != 1 or next(iter(r)) in l for l, r in fds):
        return False, "RHS not singleton or trivial"
    for i, (l, r) in enumerate(fds):
        if len(l) > 1 and any(r.issubset(closure(l - {a}, fds)) for a in l):
            return False, f"Redundant LHS attr in {sorted(l)}->{sorted(r)}"
        if r.issubset(closure(l, fds[:i] + fds[i + 1 :])):
            return False, f"Redundant FD {sorted(l)}->{sorted(r)}"
    return True, "ok"


def is_non_redundant_cover(fds):
    if any(r.issubset(l) for l, r in fds):
        return False, "Trivial FD"
    for i, (l, r) in enumerate(fds):
        if r.issubset(closure(l, fds[:i] + fds[i + 1 :])):
            return False, f"Redundant FD {sorted(l)}->{sorted(r)}"
    return True, "ok"


def _parse_attr_tokens(raw_str: str, known_attrs: frozenset[str]) -> list[str]:
    cleaned = raw_str.strip()
    if "," in cleaned or " " in cleaned:
        parts = [p.strip() for p in re.split(r"[\s,]+", cleaned) if p.strip()]
        if all(p in known_attrs for p in parts):
            return parts
    # Fall back to single-char split if all known attrs are 1-char
    if known_attrs and all(len(a) == 1 for a in known_attrs):
        chars = [ch for ch in cleaned if not ch.isspace()]
        return chars
    return [p.strip() for p in re.split(r"[\s,]+", cleaned) if p.strip()]


def evaluate_gk2_question(q: dict[str, Any], batch_file: str = "") -> dict[str, Any]:
    """
    Fail-closed evaluator for one GK2 Ch.4 question.
    Returns dict with keys: questionId, batch, type, independentResult,
    comparatorExecuted, storedMatch, status, notes.
    """
    qid = q["id"]
    qt = q.get("type", "")
    rel = q.get("relation") or {}
    U = frozenset(rel.get("attributes", q.get("attributes", [])))
    raw_fds = rel.get("fds", q.get("fds", q.get("fdsA", [])))
    fds = [(frozenset(fd["lhs"]), frozenset(fd["rhs"])) for fd in raw_fds]
    ans = q.get("answer") or {}

    entry: dict[str, Any] = {
        "questionId": qid,
        "batch": batch_file,
        "type": qt,
        "independentResult": None,
        "comparatorExecuted": False,
        "storedMatch": False,
        "status": "UNSUPPORTED_VERIFICATION",
        "notes": [],
    }

    if not U and qt not in ("closure_cardinality_order",):
        entry["notes"].append("Missing relation attributes U")
        return entry

    def finalize(ok: bool) -> dict[str, Any]:
        entry["comparatorExecuted"] = True
        entry["storedMatch"] = bool(ok)
        entry["status"] = "VERIFIED" if ok else "MISMATCH"
        return entry

    if qt == "attribute_closure":
        got = sorted(closure(q["targetSet"], fds))
        exp = sorted(ans.get("closure", []))
        entry["independentResult"] = got
        ok = (got == exp) and bool(exp)
        if not ok:
            entry["notes"].append(f"closure mismatch: stored={exp}, indep={got}")
        return finalize(ok)

    if qt == "candidate_key":
        keys, _, _, _ = all_candidate_keys(U, fds)
        got_keys = sorted(["".join(sorted(k)) for k in keys])
        stored_keys = sorted(["".join(sorted(k)) for k in ans.get("validKeys", [])])
        sample_k = "".join(sorted(ans.get("sampleMinimalKey", [])))
        entry["independentResult"] = got_keys
        ok = bool(got_keys) and (got_keys == stored_keys) and (sample_k in got_keys)
        if not ok:
            entry["notes"].append(f"keys mismatch: stored={stored_keys}, sample={sample_k}, indep={got_keys}")
        return finalize(ok)

    if qt == "candidate_keys":
        keys, tn, td, tg = all_candidate_keys(U, fds)
        got_keys = sorted(["".join(sorted(k)) for k in keys])
        stored_keys = sorted(["".join(sorted(k)) for k in ans.get("keys", [])])
        entry["independentResult"] = {"keys": got_keys, "tn": sorted(tn), "td": sorted(td), "tg": sorted(tg)}
        ok = bool(got_keys) and (got_keys == stored_keys)
        if not ok:
            entry["notes"].append(f"keys mismatch: stored={stored_keys}, indep={got_keys}")
        if "tn" in ans and sorted(ans["tn"]) != sorted(tn):
            ok = False
            entry["notes"].append(f"tn mismatch: stored={ans['tn']}, indep={sorted(tn)}")
        if "td" in ans and sorted(ans["td"]) != sorted(td):
            ok = False
            entry["notes"].append(f"td mismatch: stored={ans['td']}, indep={sorted(td)}")
        if "tg" in ans and sorted(ans["tg"]) != sorted(tg):
            ok = False
            entry["notes"].append(f"tg mismatch: stored={ans['tg']}, indep={sorted(tg)}")
        return finalize(ok)

    if qt == "closure_cardinality_order":
        sets_list = q.get("sets", [])
        if not sets_list:
            entry["notes"].append("Missing sets list")
            return entry
        comp = {item["label"]: len(closure(item["attributes"], fds)) for item in sets_list}
        entry["independentResult"] = comp
        ok = True
        stored_cards = ans.get("cardinalities", {})
        if set(stored_cards.keys()) != set(comp.keys()):
            ok = False
            entry["notes"].append(f"cardinalities keys mismatch: stored={list(stored_cards)}, indep={list(comp)}")
        for lbl, val in comp.items():
            if stored_cards.get(lbl) != val:
                ok = False
                entry["notes"].append(f"card({lbl}) mismatch: stored={stored_cards.get(lbl)}, indep={val}")
        ordered = ans.get("orderedLabels", [])
        if set(ordered) != set(comp.keys()) or len(ordered) != len(comp):
            ok = False
            entry["notes"].append("orderedLabels does not cover all labels")
        else:
            ords = [comp[l] for l in ordered]
            expected_dir = q.get("order", "asc")
            ok_dir = (
                all(ords[i] <= ords[i + 1] for i in range(len(ords) - 1))
                if expected_dir == "asc"
                else all(ords[i] >= ords[i + 1] for i in range(len(ords) - 1))
            )
            if not ok_dir:
                ok = False
                entry["notes"].append(f"order {expected_dir} failed: {ordered} -> {ords}")
        return finalize(ok)

    if qt == "minimal_cover":
        variant = q.get("coverVariant", "minimal")
        examples = ans.get("canonicalExamples", [])
        entry["independentResult"] = {"variant": variant, "examplesCount": len(examples)}
        ok = len(examples) > 0
        if not ok:
            entry["notes"].append("no canonicalExamples")
        for idx_e, ex in enumerate(examples):
            mc = [(frozenset(fd["lhs"]), frozenset(fd["rhs"])) for fd in ex]
            if not fds_equiv(fds, mc):
                ok = False
                entry["notes"].append(f"ex[{idx_e}] not equiv to F")
            if variant == "non_redundant":
                ok_nr, msg = is_non_redundant_cover(mc)
                if not ok_nr:
                    ok = False
                    entry["notes"].append(f"ex[{idx_e}] not non_redundant: {msg}")
            else:
                ok_mc, msg = is_minimal_cover(mc)
                if not ok_mc:
                    ok = False
                    entry["notes"].append(f"ex[{idx_e}] not minimal: {msg}")
        return finalize(ok)

    if qt == "normal_form":
        got_nf, got_keys = normal_form(U, fds)
        got_k_norm = sorted(["".join(sorted(k)) for k in got_keys])
        stored_k_norm = sorted(["".join(sorted(k)) for k in ans.get("candidateKeys", [])])
        entry["independentResult"] = {"highestNf": got_nf, "keys": got_k_norm}
        ok = (ans.get("highestNf") == got_nf) and (stored_k_norm == got_k_norm)
        if not ok:
            entry["notes"].append(f"NF/keys mismatch: stored=({ans.get('highestNf')}, {stored_k_norm}), indep=({got_nf}, {got_k_norm})")
        return finalize(ok)

    if qt == "lossless_join":
        got_ll, all_a_rows = chase_lossless(U, fds, q["decomposition"])
        entry["independentResult"] = {"isLossless": got_ll, "allARowNumbers1Based": all_a_rows}
        ok = (ans.get("isLossless") == got_ll)
        if not ok:
            entry["notes"].append(f"lossless mismatch: stored={ans.get('isLossless')}, indep={got_ll}")
        if ans.get("allARowNumbers1Based") is not None and ans["allARowNumbers1Based"] != all_a_rows:
            ok = False
            entry["notes"].append(f"allARows mismatch: stored={ans['allARowNumbers1Based']}, indep={all_a_rows}")
        return finalize(ok)

    if qt == "dependency_preservation":
        got_dp, missing = is_dep_preserving(U, fds, q["decomposition"])
        entry["independentResult"] = {"isPreserving": got_dp, "missingCount": len(missing)}
        ok = (ans.get("isPreserving") == got_dp)
        if not ok:
            entry["notes"].append(f"dep_pres mismatch: stored={ans.get('isPreserving')}, indep={got_dp}")
        return finalize(ok)

    if qt == "fd_projection":
        indep_proj = project_fds(U, fds, q["subSchema"])
        stored_proj = [(frozenset(fd["lhs"]), frozenset(fd["rhs"])) for fd in ans.get("projectedFds", [])]
        entry["independentResult"] = [(sorted(l), sorted(r)) for l, r in indep_proj]
        ok = fds_equiv(indep_proj, stored_proj)
        if not ok:
            entry["notes"].append("projectedFds not equivalent to Pi_S(F)")
        sub_set = frozenset(q["subSchema"])
        if any(not l.issubset(sub_set) or not r.issubset(sub_set) for l, r in stored_proj):
            ok = False
            entry["notes"].append("projectedFds contains attrs outside subSchema")
        return finalize(ok)

    if qt == "fd_equivalence":
        fdsB = [(frozenset(fd["lhs"]), frozenset(fd["rhs"])) for fd in q["fdsB"]]
        got_eq = fds_equiv(fds, fdsB)
        entry["independentResult"] = got_eq
        ok = (ans.get("equivalent") == got_eq)
        if not ok:
            entry["notes"].append(f"equiv mismatch: stored={ans.get('equivalent')}, indep={got_eq}")
        return finalize(ok)

    if qt == "decomposition":
        target_nf = q["targetNf"]
        decomp = ans.get("sampleSchemas", [])
        if not decomp:
            entry["notes"].append("Missing sampleSchemas")
            return entry
        lossless_ok, _ = chase_lossless(U, fds, decomp)
        dep_ok, missing = is_dep_preserving(U, fds, decomp)
        rank = {"1NF": 1, "2NF": 2, "3NF": 3, "BCNF": 4}
        sub_nfs = []
        for ri in decomp:
            ri_fds = project_fds(U, fds, ri)
            ri_nf, _ = normal_form(ri, ri_fds)
            sub_nfs.append((ri, ri_nf))
        entry["independentResult"] = {"lossless": lossless_ok, "depPreserving": dep_ok, "subNfs": sub_nfs}
        ok = True
        if frozenset().union(*decomp) != U:
            ok = False
            entry["notes"].append("union of decomp != U")
        if q.get("requireLossless") and not lossless_ok:
            ok = False
            entry["notes"].append("decomp is LOSSY")
        if q.get("requireDepPreserving") and not dep_ok:
            ok = False
            entry["notes"].append(f"decomp loses dependencies: {missing}")
        for ri, ri_nf in sub_nfs:
            if rank[ri_nf] < rank[target_nf]:
                ok = False
                entry["notes"].append(f"subschema {ri} only reaches {ri_nf} < {target_nf}")
        return finalize(ok)

    if qt == "single_choice":
        if qid == "ch4-khang-2021-2-q3":
            ll, rows_a = chase_lossless(U, fds, [list("ABC"), list("CE"), list("DE")])
            dp, _ = is_dep_preserving(U, fds, [list("ABC"), list("CE"), list("DE")])
            entry["independentResult"] = {"lossless": ll, "depPres": dp, "allARows": rows_a}
            ok = ll and dp and (ans.get("correctOptionId") == "opt-d")
            if not ok:
                entry["notes"].append("khang-2021-2-q3 check failed")
            return finalize(ok)
        if qid == "ch4-slide-c4-b5b":
            cl = closure(["B", "G"], fds)
            entailed = "C" in cl
            entry["independentResult"] = {"closure_BG": sorted(cl), "entailed_C": entailed}
            ok = entailed and (ans.get("correctOptionId") == "opt-yes")
            if not ok:
                entry["notes"].append("slide-c4-b5b check failed")
            return finalize(ok)
        if qid == "ch4-syn-mcq-preserve":
            ll, _ = chase_lossless(U, fds, [list("AC"), list("BC")])
            dp, _ = is_dep_preserving(U, fds, [list("AC"), list("BC")])
            entry["independentResult"] = {"lossless": ll, "depPres": dp}
            ok = ll and (not dp) and (ans.get("correctOptionId") == "opt-b")
            if not ok:
                entry["notes"].append("syn-mcq-preserve check failed")
            return finalize(ok)
        if qid == "ch4-moodle-ck-2020-q5":
            nf, keys = normal_form(U, fds)
            entry["independentResult"] = {"highestNf": nf, "keys": [sorted(k) for k in keys]}
            ok = (nf == "2NF") and (ans.get("correctOptionId") == "opt-c")
            if not ok:
                entry["notes"].append("moodle-ck-2020-q5 check failed")
            return finalize(ok)
        if qid == "ch4-moodle-ck-2020-q17":
            cl = sorted(closure(["A", "D"], fds))
            opt_map = {o["id"]: o["text"] for o in q.get("options", [])}
            chosen_id = ans.get("correctOptionId")
            chosen_attrs = sorted(list(opt_map.get(chosen_id, "")))
            entry["independentResult"] = {"closure_AD": "".join(cl), "chosenText": opt_map.get(chosen_id)}
            ok = ("".join(cl) == "ACDE") and (chosen_attrs == cl) and (chosen_id == "opt-c")
            if not ok:
                entry["notes"].append(f"moodle-ck-2020-q17 check failed: indep={cl}, chosen={chosen_attrs}")
            return finalize(ok)
        entry["notes"].append(f"Unhandled single_choice question ID: {qid}")
        return entry

    if qt == "worked_solution":
        summary = ans.get("finalSummary", "")
        if qid in ("ch4-khang-p4-q8", "ch4-khang-p5-q8"):
            m = re.search(r"\{([^}]+)\}", summary)
            if not m:
                entry["notes"].append("Could not parse Fc set from finalSummary")
                return finalize(False)
            fd_strs = [s.strip() for s in m.group(1).split(",") if s.strip()]
            parsed_mc = []
            for s in fd_strs:
                l_s, r_s = [x.strip() for x in s.split("->")]
                parsed_mc.append((frozenset(list(l_s)), frozenset(list(r_s))))
            split_mc = [(l, frozenset([a])) for l, r in parsed_mc for a in r]
            eq = fds_equiv(fds, split_mc)
            ok_mc, msg = is_minimal_cover(split_mc)
            entry["independentResult"] = {"equiv": eq, "isMinimalCover": ok_mc, "msg": msg}
            ok = eq and ok_mc
            if not ok:
                entry["notes"].append(f"worked_solution Fc failed: eq={eq}, mc={msg}")
            return finalize(ok)

        if qid == "ch4-slide-c4-b3":
            cl_ab = sorted(closure(["a", "b"], fds))
            m_cl = re.search(r"\(ab\)\+\s*=\s*\{([^}]+)\}", summary)
            parsed_cl = sorted(x.strip() for x in m_cl.group(1).split(",")) if m_cl else []
            # Also verify intermediate Armstrong derived FDs in referenceSteps are all entailed by F
            derived_ok = True
            for step_txt in ans.get("referenceSteps", []):
                for l_s, r_s in re.findall(r"\b([a-z]+)\s*->\s*([a-z]+)\b", step_txt):
                    if not frozenset(list(r_s)).issubset(closure(list(l_s), fds)):
                        derived_ok = False
                        entry["notes"].append(f"Step FD {l_s}->{r_s} not entailed by F")
            entry["independentResult"] = {
                "closure_ab": cl_ab,
                "stored_closure_ab": parsed_cl,
                "e_in": "e" in cl_ab,
                "g_in": "g" in cl_ab,
                "derivedStepsEntailed": derived_ok,
            }
            ok = ("e" in cl_ab) and ("g" in cl_ab) and (parsed_cl == cl_ab) and derived_ok
            if not ok:
                entry["notes"].append(f"slide-c4-b3 mismatch: stored={parsed_cl}, indep={cl_ab}")
            return finalize(ok)

        if qid == "ch4-trinh-20232-q2":
            # Parse the 4 claimed derived FDs from finalSummary (before any parenthetical)
            base_part = summary.split(":", 1)[-1]
            derived_pairs = re.findall(r"\b([A-Z]+)\s*->\s*([A-Z]+)\b", base_part)
            orig_set = {(l, r) for l, r in fds}
            valid_fds = []
            all_ok = len(derived_pairs) >= 4
            for l_s, r_s in derived_pairs:
                l_f, r_f = frozenset(list(l_s)), frozenset(list(r_s))
                is_new = (l_f, r_f) not in orig_set
                entailed = r_f.issubset(closure(l_f, fds))
                non_trivial = not r_f.issubset(l_f)
                valid_fds.append({"fd": f"{l_s}->{r_s}", "isNew": is_new, "entailed": entailed, "nonTrivial": non_trivial})
                if not (is_new and entailed and non_trivial):
                    all_ok = False
                    entry["notes"].append(f"Invalid derived FD {l_s}->{r_s}")
            entry["independentResult"] = {"closure_AC": sorted(closure(["A", "C"], fds)), "checkedDerived": valid_fds}
            return finalize(all_ok)

        if qid == "ch4-trinh-2025-teste-q2b":
            main_part = summary.split("(", 1)[0]
            derived_pairs = re.findall(r"\b([A-Z]+)\s*->\s*([A-Z]+)\b", main_part)
            orig_set = {(l, r) for l, r in fds}
            valid_fds = []
            all_ok = len(derived_pairs) >= 4
            for l_s, r_s in derived_pairs:
                l_f, r_f = frozenset(list(l_s)), frozenset(list(r_s))
                is_new = (l_f, r_f) not in orig_set
                entailed = r_f.issubset(closure(l_f, fds))
                non_trivial = not r_f.issubset(l_f)
                valid_fds.append({"fd": f"{l_s}->{r_s}", "isNew": is_new, "entailed": entailed, "nonTrivial": non_trivial})
                if not (is_new and entailed and non_trivial):
                    all_ok = False
                    entry["notes"].append(f"Invalid derived FD {l_s}->{r_s}")
            entry["independentResult"] = {
                "A+": sorted(closure(["A"], fds)),
                "C+": sorted(closure(["C"], fds)),
                "E+": sorted(closure(["E"], fds)),
                "checkedDerived": valid_fds,
            }
            return finalize(all_ok)

        if qid == "ch4-trinh-2025-teste-q3c":
            ctx_decomp = (q.get("context") or {}).get("referenceDecomposition") or []
            if not ctx_decomp:
                entry["notes"].append("Missing context.referenceDecomposition")
                return finalize(False)
            ll, all_a = chase_lossless(U, fds, ctx_decomp)
            dp, missing = is_dep_preserving(U, fds, ctx_decomp)
            summary_lower = summary.lower()
            claims_ll = ("bảo toàn thông tin" in summary_lower or "lossless-join" in summary_lower) and ("không mất mát" not in summary_lower or "bảo toàn thông tin" in summary_lower)
            claims_dp = "bảo toàn tập phụ thuộc hàm" in summary_lower or "dependency-preserving" in summary_lower
            entry["independentResult"] = {"lossless": ll, "depPres": dp, "allARows": all_a, "missing": len(missing)}
            ok = ll and dp and claims_ll and claims_dp
            if not ok:
                entry["notes"].append(f"trinh-2025-teste-q3c mismatch: ll={ll}, dp={dp}, claims=({claims_ll}, {claims_dp})")
            return finalize(ok)

        if qid == "ch4-slide-c4-b10b":
            # Parse r1(...), r2(...), r3(...), r4(...) directly from stored finalSummary
            groups = re.findall(r"r\d+\(([^)]+)\)", summary)
            decomp = [[x.strip() for x in grp.split(",") if x.strip()] for grp in groups]
            if not decomp:
                entry["notes"].append("Could not parse decomposition schemas from finalSummary")
                return finalize(False)
            cover_ok = frozenset().union(*decomp) == U
            ll, all_a = chase_lossless(U, fds, decomp)
            dp, missing = is_dep_preserving(U, fds, decomp)
            rank = {"1NF": 1, "2NF": 2, "3NF": 3, "BCNF": 4}
            sub_nfs = {",".join(r): normal_form(r, project_fds(U, fds, r))[0] for r in decomp}
            all_3nf_or_higher = all(rank[nf] >= 3 for nf in sub_nfs.values())
            entry["independentResult"] = {
                "parsedDecomp": decomp,
                "coverU": cover_ok,
                "lossless": ll,
                "allARows": all_a,
                "depPres": dp,
                "subNfs": sub_nfs,
            }
            ok = cover_ok and ll and dp and all_3nf_or_higher
            if not ok:
                entry["notes"].append(f"slide-c4-b10b failed: cover={cover_ok}, ll={ll}, dp={dp}, subNfs={sub_nfs}")
            return finalize(ok)

        entry["notes"].append(f"Unhandled worked_solution question ID: {qid}")
        return entry

    entry["notes"].append(f"Unsupported question type: {qt}")
    return entry


def main():
    DEFAULT_OUT_DIR.mkdir(parents=True, exist_ok=True)
    ch4_idx = json.loads((ROOT / "data/questions/ch4/index.json").read_text(encoding="utf-8"))
    results = []
    issues = []

    for f in ch4_idx["batches"]:
        qs = json.loads((ROOT / "data/questions/ch4" / f["file"]).read_text(encoding="utf-8"))
        for q in qs:
            entry = evaluate_gk2_question(q, batch_file=f["file"])
            results.append(entry)
            if entry["status"] != "VERIFIED" or entry["notes"]:
                issues.append(entry)

    out_path = DEFAULT_OUT_DIR / "gk2-91-independent-audit.json"
    out_path.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    verified = sum(1 for r in results if r["status"] == "VERIFIED")
    mismatches = sum(1 for r in results if r["status"] == "MISMATCH")
    unsupported = sum(1 for r in results if r["status"] == "UNSUPPORTED_VERIFICATION")
    print(f"GK2 Audited: {verified}/{len(results)} VERIFIED, {mismatches} MISMATCH, {unsupported} UNSUPPORTED_VERIFICATION")
    for it in issues:
        print(" ", it)


if __name__ == "__main__":
    main()
