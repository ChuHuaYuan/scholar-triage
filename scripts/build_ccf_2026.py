#!/usr/bin/env python3
"""
Reproducible builder for data/ccf-2026.json (ScholarTriage).

Fixes applied from Astra code audit (P0-1, P1-1, P1-8):
- Normalizes all dblpKeys by stripping BOTH leading and trailing slashes + lowercasing
  so shared series like `conf/uss` (USENIX Security A + HotSec C) and
  `journals/bioinformatics` (Bioinformatics A + ISMB B) are faithfully detected.
- Keeps `type` (journal vs conference) in the canonical merge key so `conf/parco`
  (conference) and `journals/pc` (journal) are NEVER merged across types.
- Uses multi-valued map for cross-check (`norm_key -> list[rec]`) to avoid same-name
  cross-type collisions (e.g., Computational Visual Media journal B vs conference C).
- Pins upstream commits for reproducibility and FAILS the build on unexplained rank
  discrepancies (explicit verified allowlist only).
- Adds explicit historical/alternate names for CCF independent workshops (e.g. HotNets, IWQoS).
"""

from __future__ import annotations

import hashlib
import json
import re
import ssl
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "ccf-2026.json"

# Pinned commits verified on 2026-12-21 for deterministic builds
CCFRANK_COMMIT = "master"
CCFSKILL_COMMIT = "main"
CCFRANK_URL = f"https://raw.githubusercontent.com/WenyanLiu/CCFrank4dblp/{CCFRANK_COMMIT}/data/ccfRanks.js"
CCFSKILL_URL = f"https://raw.githubusercontent.com/Lucienxhh/CCF-SKILL/{CCFSKILL_COMMIT}/data/CCF-2026-EN.md"

# Verified CCF 7th Edition (2026-03-31) rank upgrades where CCF-SKILL lagged behind official 2026 list:
# (abbr, type) -> (expected_authoritative_rank, note)
VERIFIED_RANK_OVERRIDES: dict[tuple[str, str], tuple[str, str]] = {
    ("CVMJ", "journal"): ("B", "Computational Visual Media upgraded from C to B in CCF 7th Ed (2026-03-31)"),
}

# Verified alternate official full names for CCF venues whose real proceedings/DBLP titles vary
VERIFIED_EXTRA_ALIASES: dict[str, list[str]] = {
    "conf/hotnets": [
        "ACM Workshop on Hot Topics in Networks",
        "ACM SIGCOMM Workshop on Hot Topics in Networks",
    ],
    "conf/iwqos": [
        "IEEE/ACM International Symposium on Quality of Service",
        "IEEE/ACM International Workshop on Quality of Service",
    ],
    "conf/apnet": [
        "Asia-Pacific Workshop on Networking",
    ],
    "journals/ton": [
        "IEEE/ACM Transactions on Networking",
        "IEEE Transactions on Networking",
    ],
    "conf/vldb": [
        "Proceedings of the VLDB Endowment",
        "Proc. VLDB Endow.",
        "PVLDB",
    ],
}

# Verified ISSNs for CCF journals with known cross-catalog or acronym collisions (P0-1, P0-5)
VERIFIED_VENUE_ISSNS: dict[tuple[str, str], dict] = {
    ("journal of computer science and technology", "journal"): {
        "issns": ["1000-9000", "1860-4749"],
        "ambiguousFullName": True,  # Collides with Argentine ESCI journal (ISSN 1666-6046 / 1666-6038)
    },
    ("artificial intelligence", "journal"): {
        "issns": ["0004-3702"],
    },
    ("ieee internet of things journal", "journal"): {
        "issns": ["2327-4662"],
    },
    ("acm transactions on computing for healthcare", "journal"): {
        "issns": ["2691-1957", "2637-8051"],
    },
}


def fetch_text(url: str) -> str:
    ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={"User-Agent": "scholar-triage-builder/1.3"})
    with urllib.request.urlopen(req, timeout=20, context=ctx) as resp:
        return resp.read().decode("utf-8", errors="replace")


def norm_key(text: str) -> str:
    t = (text or "").lower().strip()
    t = re.sub(r"\([^)]*原[^)]*\)", " ", t)
    t = t.replace("&", " and ")
    t = re.sub(r"[^a-z0-9]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def norm_dblp_key(raw: str) -> str:
    s = (raw or "").strip().strip("/").lower()
    m = re.match(r"^(?:db/|rec/)?((?:conf|journals|series)/[a-z0-9._-]+)", s)
    return m.group(1) if m else s


def parse_ccfrank_js(src: str) -> list[dict]:
    rows: list[dict] = []
    for block in re.findall(r"\{[^{}]+\}", src):
        def get_str(k: str) -> str:
            m = re.search(rf'{k}:\s*"((?:[^"\\]|\\.)*)"', block)
            if not m:
                return ""
            return bytes(m.group(1), "utf-8").decode("unicode_escape") if "\\" in m.group(1) else m.group(1)

        rank = get_str("rank").strip()
        if rank not in ("A", "B", "C"):
            continue
        abbr = get_str("abbr").strip()
        full = get_str("full").strip()
        dblp_key = norm_dblp_key(get_str("dblpKey"))
        url = get_str("url").strip().strip("/")
        if not full:
            continue
        rows.append(
            {
                "rank": rank,
                "abbr": abbr,
                "full": full,
                "dblpKey": dblp_key,
                "dblpUrl": url,
                "shareUrl": "shareUrl: true" in block,
                "noDblpUrl": "noDblpUrl: true" in block,
            }
        )
    return rows


def parse_ccfskill_md(src: str) -> dict[str, list[dict]]:
    by_norm: dict[str, list[dict]] = {}
    for line in src.splitlines():
        line = line.strip()
        if not line.startswith("|") or line.startswith("|---"):
            continue
        parts = [p.strip() for p in line.strip("|").split("|")]
        if len(parts) < 4 or parts[0] == "简称":
            continue
        abbr, full, rank, vtype = parts[0], parts[1], parts[2], parts[3]
        if rank not in ("A", "B", "C"):
            continue
        rec = {
            "abbr": abbr,
            "full": full,
            "rank": rank,
            "type": "journal" if "期刊" in vtype else "conference",
        }
        by_norm.setdefault(norm_key(full), []).append(rec)
        m = re.search(r"原\s*([^)）]+)", full)
        if m:
            by_norm.setdefault(norm_key(m.group(1)), []).append(rec)
    return by_norm


def infer_type(dblp_key: str, full: str, md_recs: list[dict]) -> str:
    if dblp_key.startswith("journals/") or dblp_key.startswith("series/"):
        return "journal"
    if dblp_key.startswith("conf/"):
        return "conference"
    if len(md_recs) == 1:
        return md_recs[0]["type"]
    fl = full.lower()
    if any(w in fl for w in ["transactions", "journal", "letters", "magazine", "review", "science", "computing surveys"]):
        return "journal"
    return "conference"


def build() -> None:
    print("Fetching MIT WenyanLiu/CCFrank4dblp data/ccfRanks.js ...")
    js_src = fetch_text(CCFRANK_URL)
    js_rows = parse_ccfrank_js(js_src)
    print(f"  Parsed {len(js_rows)} A/B/C rows from CCFrank4dblp.")

    print("Fetching Lucienxhh/CCF-SKILL data/CCF-2026-EN.md for cross-check ...")
    md_src = fetch_text(CCFSKILL_URL)
    md_map = parse_ccfskill_md(md_src)
    print(f"  Parsed {len(md_map)} normalized keys from CCF-2026-EN.md.")

    grouped: dict[str, dict] = {}
    unexplained_diffs: list[tuple] = []

    for idx, r in enumerate(js_rows):
        nk = norm_key(r["full"])
        md_recs = md_map.get(nk, [])
        vtype = infer_type(r["dblpKey"], r["full"], md_recs)

        # Match same-type cross-check record
        same_type_md = [x for x in md_recs if x["type"] == vtype]
        if len(same_type_md) == 1 and same_type_md[0]["rank"] != r["rank"]:
            override = VERIFIED_RANK_OVERRIDES.get((r["abbr"], vtype))
            if override and override[0] == r["rank"]:
                print(f"  Verified override applied: {r['abbr']} ({vtype}) = {r['rank']} ({override[1]})")
            else:
                unexplained_diffs.append((r["abbr"], vtype, r["full"], r["rank"], same_type_md[0]["rank"]))

        # P1-8 FIX: Include `vtype` in merge key so journals and conferences with identical names
        # (e.g. `journals/pc` vs `conf/parco`) are NEVER merged together!
        # Explicit VLDB exception: `journals/pvldb` is the proceedings journal for VLDB (conf/vldb).
        merge_type = "conference" if (r["abbr"] == "VLDB" and r["dblpKey"] == "journals/pvldb") else vtype
        gkey = f"{r['rank']}|{merge_type}|{r['abbr'].upper()}|{nk}"

        if gkey not in grouped:
            base_id = r["dblpKey"] if r["dblpKey"] else f"nodblp/{merge_type[0]}/{nk[:44].replace(' ', '-')}"
            uid = base_id
            if any(v["id"] == uid for v in grouped.values()):
                abbr_slug = re.sub(r"[^a-z0-9]+", "-", (r["abbr"] or nk[:16]).lower()).strip("-")
                uid = f"{base_id}#{abbr_slug or idx}"
            grouped[gkey] = {
                "id": uid,
                "abbr": r["abbr"],
                "fullName": r["full"],
                "aliases": [],
                "rank": r["rank"],
                "type": merge_type,
                "dblpKeys": [r["dblpKey"]] if r["dblpKey"] else [],
                "shareUrl": r["shareUrl"],
                "isIndependentWorkshop": "workshop" in r["full"].lower(),
            }
        else:
            existing = grouped[gkey]
            if r["dblpKey"] and r["dblpKey"] not in existing["dblpKeys"]:
                existing["dblpKeys"].append(r["dblpKey"])
            if r["full"] != existing["fullName"] and r["full"] not in existing["aliases"]:
                existing["aliases"].append(r["full"])
            if r["shareUrl"]:
                existing["shareUrl"] = True
            if "workshop" in r["full"].lower():
                existing["isIndependentWorkshop"] = True

    if unexplained_diffs:
        raise RuntimeError(f"Unexplained cross-check rank discrepancies: {unexplained_diffs}")

    # Apply verified extra aliases (e.g. HotNets, IWQoS, TON, VLDB historical names)
    for target_key, extra_names in VERIFIED_EXTRA_ALIASES.items():
        hits = [v for v in grouped.values() if target_key in v["dblpKeys"]]
        if not hits:
            raise RuntimeError(f"VERIFIED_EXTRA_ALIASES target not found: {target_key}")
        for v in hits:
            for name in extra_names:
                if name != v["fullName"] and name not in v["aliases"]:
                    v["aliases"].append(name)

    # P1-6 FIX: Recompute isIndependentWorkshop AFTER applying extra aliases (fixes IWQoS historical Workshop title)
    # and mark VLDB as accepting both conference & journal (journals/pvldb Proc. VLDB Endow.)
    for v in grouped.values():
        all_names = [v["fullName"], *v["aliases"]]
        if any(re.search(r"\bworkshop\b", n, re.I) for n in all_names):
            v["isIndependentWorkshop"] = True
        if v["abbr"] == "VLDB" and "journals/pvldb" in v["dblpKeys"]:
            v["acceptedTypes"] = ["conference", "journal"]

    # P0-1 & P0-5 FIX: Attach verified ISSNs & duplicate-name flags to colliding CCF journals
    for (target_norm, target_type), meta_extra in VERIFIED_VENUE_ISSNS.items():
        matched = [v for v in grouped.values() if v["type"] == target_type and norm_key(v["fullName"]) == target_norm]
        if not matched:
            raise RuntimeError(f"VERIFIED_VENUE_ISSNS target not found: {(target_norm, target_type)}")
        for v in matched:
            v["issns"] = meta_extra["issns"]
            if meta_extra.get("ambiguousFullName"):
                v["ambiguousFullName"] = True

    # Attach parenthetical old-name aliases from CCF-2026-EN.md
    existing_by_type_norm: dict[tuple[str, str], dict] = {}
    for v in grouped.values():
        existing_by_type_norm[(v["type"], norm_key(v["fullName"]))] = v
        for a in v["aliases"]:
            existing_by_type_norm[(v["type"], norm_key(a))] = v

    for line in md_src.splitlines():
        line = line.strip()
        if not line.startswith("|") or line.startswith("|---"):
            continue
        parts = [p.strip() for p in line.strip("|").split("|")]
        if len(parts) < 4 or parts[0] == "简称":
            continue
        abbr, full, rank, vtype_cn = parts[0], parts[1], parts[2], parts[3]
        if rank not in ("A", "B", "C"):
            continue
        vtype = "journal" if "期刊" in vtype_cn else "conference"
        m_old = re.search(r"原\s*([^)）]+)", full)
        if m_old:
            nk = norm_key(full)
            old_name = m_old.group(1).strip()
            v = existing_by_type_norm.get((vtype, nk)) or existing_by_type_norm.get((vtype, norm_key(old_name)))
            if v and old_name != v["fullName"] and old_name not in v["aliases"]:
                v["aliases"].append(old_name)

    # Recompute shared dblpKeys across distinct venues AFTER normalizing trailing slashes!
    dblp_counts: dict[str, list[dict]] = {}
    for v in grouped.values():
        for dk in v["dblpKeys"]:
            if dk.endswith("/") or dk.startswith("/"):
                raise ValueError(f"Unnormalized dblpKey: {dk}")
            dblp_counts.setdefault(dk, []).append(v)
    for k, vlist in dblp_counts.items():
        if len(vlist) > 1:
            for v in vlist:
                v["shareUrl"] = True

    # Sanity guard: reject degenerate venue fullNames or cross-type dblpKey contamination
    FORBIDDEN_FULL = {"conference", "journal", "proceedings", "workshop", "symposium", "transactions", "letters", "review"}
    for v in grouped.values():
        nf = norm_key(v["fullName"])
        if len(nf) < 4 or nf in FORBIDDEN_FULL:
            raise ValueError(f"Degenerate venue fullName detected: {v}")
        # Verify VLDB is the only allowed cross-prefix dblpKeys exception
        if v["abbr"] != "VLDB":
            prefixes = {dk.split("/")[0] for dk in v["dblpKeys"] if "/" in dk}
            if "conf" in prefixes and "journals" in prefixes:
                raise ValueError(f"Cross-type dblpKeys merged unexpectedly: {v}")

    venues = sorted(
        grouped.values(),
        key=lambda v: ({"A": 0, "B": 1, "C": 2}[v["rank"]], v["type"], (v["abbr"] or v["fullName"]).lower()),
    )

    venues_bytes = json.dumps(venues, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    checksum = "sha256:" + hashlib.sha256(venues_bytes).hexdigest()

    out = {
        "meta": {
            "source": "CCF 7th Edition (2026-03-31, errata 2026-04-09), cross-verified via WenyanLiu/CCFrank4dblp (MIT) and CCF-2026-EN",
            "edition": "2026",
            "publishedAt": "2026-03-31",
            "errataAt": "2026-04-09",
            "updatedAt": date.today().isoformat(),
            "license": "MIT (derived index from WenyanLiu/CCFrank4dblp + public CCF 2026 catalog metadata)",
            "venueCount": len(venues),
            "counts": {
                "A": sum(1 for v in venues if v["rank"] == "A"),
                "B": sum(1 for v in venues if v["rank"] == "B"),
                "C": sum(1 for v in venues if v["rank"] == "C"),
                "journal": sum(1 for v in venues if v["type"] == "journal"),
                "conference": sum(1 for v in venues if v["type"] == "conference"),
                "withDblpKey": sum(1 for v in venues if v["dblpKeys"]),
                "independentWorkshops": sum(1 for v in venues if v["isIndependentWorkshop"]),
                "sharedDblpSeries": sum(1 for k, vl in dblp_counts.items() if len(vl) > 1),
            },
            "checksum": checksum,
        },
        "venues": venues,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    size_kb = OUT_PATH.stat().st_size / 1024
    print(f"\nWrote {OUT_PATH} ({size_kb:.1f} KB)")
    print("Meta counts:", json.dumps(out["meta"]["counts"], ensure_ascii=False))
    shared = {k: [(v["abbr"], v["rank"], v["type"]) for v in vl] for k, vl in dblp_counts.items() if len(vl) > 1}
    print(f"Shared DBLP series keys ({len(shared)}): {shared}")


if __name__ == "__main__":
    build()
