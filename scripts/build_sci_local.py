#!/usr/bin/env python3
"""
Local-only personal SCI/JCR index builder for ScholarTriage (`data/sci-journals.json`).

IMPORTANT COPYRIGHT / COMPLIANCE NOTICE:
- This repository does NOT bundle or download commercial/licensed journal metrics
  (Clarivate JCR Impact Factor or CAS Partition Table data).
- Provide paths to your own lawfully obtained local UTF-8 CSV exports via CLI flags:
    python scripts/build_sci_local.py --cas path/to/cas_2025.csv --jcr path/to/jcr_2024.csv
- Output (`data/sci-journals.json`) is gitignored and strictly for personal local use.

Expected CSV column headers:
- CAS CSV (`--cas`): `Journal`, `ISSN/EISSN`, `大类分区`, `Top`, `大类`, `Web of Science`
- JCR CSV (`--jcr`): `Journal`, `ISSN`, `eISSN`, `IF Quartile(2024)`, `IF(2024)`
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "sci-journals.json"

ISSN_RE = re.compile(r"\b(\d{4}-\d{3}[\dXx])\b")


def norm_journal_name(raw: str) -> str:
    s = (raw or "").strip().lower()
    s = s.replace("&amp;", " and ").replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if s.startswith("the "):
        s = s[4:]
    return s


def is_valid_issn(issn: str) -> bool:
    """ISO 3297 modulo-11 ISSN check-digit validator."""
    m = re.fullmatch(r"(\d{4})-(\d{3})([\dX])", (issn or "").strip().upper())
    if not m:
        return False
    digits = m.group(1) + m.group(2)
    check_char = m.group(3)
    total = sum(int(d) * (8 - i) for i, d in enumerate(digits))
    rem = (11 - (total % 11)) % 11
    expected = "X" if rem == 10 else str(rem)
    return check_char == expected


def extract_issns(raw: str) -> tuple[list[str], list[str]]:
    valid: list[str] = []
    invalid: list[str] = []
    for m in ISSN_RE.findall(raw or ""):
        u = m.upper()
        if is_valid_issn(u):
            if u not in valid:
                valid.append(u)
        else:
            if u not in invalid:
                invalid.append(u)
    return valid, invalid


def parse_cas_tier(raw: str) -> int | None:
    m = re.match(r"^\s*([1-4])\b", raw or "")
    return int(m.group(1)) if m else None


def parse_if(raw: str) -> tuple[float | None, bool]:
    """Preserve `<` bound indicator for IF `<0.1` instead of conflating with exact `0.1`."""
    s = (raw or "").strip()
    is_lt = s.startswith("<")
    num_s = s.lstrip("<>=").strip()
    try:
        v = float(num_s)
        return (round(v, 2), is_lt) if v >= 0 else (None, False)
    except Exception:
        return (None, False)


def parse_quartiles(raw: str) -> tuple[str, bool]:
    qs = sorted(set(re.findall(r"\b(Q[1-4])\b", (raw or "").upper())))
    if not qs:
        return "", False
    return qs[0], len(qs) > 1


def build(cas_path: Path | None, jcr_path: Path | None, out_path: Path = OUT_PATH) -> None:
    if not cas_path and not jcr_path:
        raise SystemExit("Please supply at least one local CSV via --cas and/or --jcr.")

    journals: list[dict] = []
    by_issn: dict[str, dict] = {}
    by_norm: dict[str, list[dict]] = {}
    invalid_issns: list[dict] = []

    if cas_path:
        print(f"Reading local CAS CSV: {cas_path} ...")
        with cas_path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                name = (row.get("Journal") or "").strip()
                if not name:
                    continue
                issns, bad_issns = extract_issns(row.get("ISSN/EISSN") or "")
                for bi in bad_issns:
                    invalid_issns.append({"source": "CAS", "journal": name, "issn": bi})
                tier = parse_cas_tier(row.get("大类分区") or "")
                is_top = (row.get("Top") or "").strip() == "是"
                cat = (row.get("大类") or "").strip()
                wos = (row.get("Web of Science") or "").strip()
                nk = norm_journal_name(name)
                if not nk and not issns:
                    continue

                rec = {
                    "i": issns,
                    "n": name,
                    "c": tier,
                    "t": 1 if is_top else 0,
                    "cat": cat,
                    "w": wos,
                    "q": "",
                    "qm": 0,
                    "f": None,
                    "fl": 0,
                }
                journals.append(rec)
                for issn in issns:
                    by_issn.setdefault(issn, rec)
                if nk:
                    by_norm.setdefault(nk, []).append(rec)
        print(f"  Loaded {len(journals)} CAS journals.")

    jcr_matched = 0
    jcr_added = 0
    disjoint_blocked = 0
    if jcr_path:
        print(f"Reading local JCR CSV: {jcr_path} ...")
        with jcr_path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                name = (row.get("Journal") or "").strip()
                issns, bad_issns = extract_issns(f"{row.get('ISSN') or ''} {row.get('eISSN') or ''}")
                for bi in bad_issns:
                    invalid_issns.append({"source": "JCR", "journal": name, "issn": bi})
                q, q_multi = parse_quartiles(row.get("IF Quartile(2024)") or row.get("IF Quartile") or "")
                jif, if_lt = parse_if(row.get("IF(2024)") or row.get("IF") or "")
                if not q and jif is None:
                    continue
                nk = norm_journal_name(name)

                target = None
                for issn in issns:
                    if issn in by_issn:
                        target = by_issn[issn]
                        break
                if target is None and nk in by_norm:
                    cands = by_norm[nk]
                    if len(cands) == 1:
                        cand = cands[0]
                        if cand["i"] and issns and not (set(cand["i"]) & set(issns)):
                            disjoint_blocked += 1
                            target = None
                        else:
                            target = cand

                if target is not None:
                    for issn in issns:
                        if issn not in target["i"]:
                            target["i"].append(issn)
                        by_issn.setdefault(issn, target)
                    if q and (not target["q"] or q < target["q"]):
                        target["q"] = q
                    if q_multi:
                        target["qm"] = 1
                    if jif is not None and (target["f"] is None or jif > target["f"]):
                        target["f"] = jif
                        target["fl"] = 1 if if_lt else 0
                    jcr_matched += 1
                else:
                    rec = {
                        "i": issns,
                        "n": name,
                        "c": None,
                        "t": 0,
                        "cat": "",
                        "w": "",
                        "q": q,
                        "qm": 1 if q_multi else 0,
                        "f": jif,
                        "fl": 1 if if_lt else 0,
                    }
                    journals.append(rec)
                    for issn in issns:
                        by_issn.setdefault(issn, rec)
                    if nk:
                        by_norm.setdefault(nk, []).append(rec)
                    jcr_added += 1

        print(
            f"  Merged JCR: {jcr_matched} matched to CAS, {jcr_added} JCR-only added, "
            f"{disjoint_blocked} disjoint-ISSN name merges blocked (total={len(journals)})."
        )

    duplicate_names = {
        nk: [{"n": r["n"], "i": r["i"]} for r in lst]
        for nk, lst in by_norm.items()
        if len(lst) > 1
    }
    short_names = [r["n"] for r in journals if 0 < len(norm_journal_name(r["n"])) < 4]

    compact: list[dict] = []
    for r in journals:
        obj: dict = {"n": r["n"]}
        if r["i"]:
            obj["i"] = r["i"]
        if r["c"] is not None:
            obj["c"] = r["c"]
        if r["t"]:
            obj["t"] = 1
        if r["cat"]:
            obj["cat"] = r["cat"]
        if r["w"]:
            obj["w"] = r["w"]
        if r["q"]:
            obj["q"] = r["q"]
        if r["qm"]:
            obj["qm"] = 1
        if r["f"] is not None:
            obj["f"] = r["f"]
        if r["fl"]:
            obj["fl"] = 1
        compact.append(obj)

    payload_bytes = json.dumps(compact, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    checksum = "sha256:" + hashlib.sha256(payload_bytes).hexdigest()

    out = {
        "meta": {
            "source": "Local personal index compiled from user-supplied local CSV files",
            "casEdition": "2025",
            "jcrEdition": "2024",
            "localPersonalUseOnly": True,
            "updatedAt": date.today().isoformat(),
            "journalCount": len(compact),
            "counts": {
                "cas1": sum(1 for x in compact if x.get("c") == 1),
                "casTop": sum(1 for x in compact if x.get("t") == 1),
                "withJcrQ": sum(1 for x in compact if x.get("q")),
                "withIf": sum(1 for x in compact if x.get("f") is not None),
            },
            "anomalies": {
                "duplicateNameCount": len(duplicate_names),
                "duplicateNames": list(duplicate_names.keys()),
                "invalidChecksumIssnCount": len(invalid_issns),
                "shortNameCount": len(short_names),
                "disjointIssnMergesBlocked": disjoint_blocked,
            },
            "checksum": checksum,
        },
        "journals": compact,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(f"\nWrote {out_path} ({size_kb:.1f} KB)")
    print("Meta counts:", json.dumps(out["meta"]["counts"], ensure_ascii=False))
    print("Anomalies:", json.dumps(out["meta"]["anomalies"], ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="Compile local personal SCI/JCR index from local CSV files.")
    parser.add_argument("--cas", type=Path, default=None, help="Path to local CAS partition CSV (UTF-8)")
    parser.add_argument("--jcr", type=Path, default=None, help="Path to local JCR metrics CSV (UTF-8)")
    parser.add_argument("--out", type=Path, default=OUT_PATH, help="Output JSON path (default: data/sci-journals.json)")
    args = parser.parse_args()
    build(args.cas, args.jcr, args.out)


if __name__ == "__main__":
    main()
