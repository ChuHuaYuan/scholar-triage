#!/usr/bin/env python3
"""
Builds two clean, provenance-tracked offline datasets:
1. data/cn-journals.json: CCF 2025 计算领域高质量科技期刊分级目录 (T1/T2/T3, strict zh vs en lang separation).
2. data/warning-journals.json: Official CAS International Journal Warning Lists (2025: 5 journals, 2024: 24 journals),
   explicitly year-stamped and respecting CAS's non-cumulative policy.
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
CN_OUT = ROOT / "data" / "cn-journals.json"
WARN_OUT = ROOT / "data" / "warning-journals.json"

CCF_CN_2025_URL = "https://raw.githubusercontent.com/Lucienxhh/CCF-SKILL/main/data/CCF-2025-CN.md"

# Official CCF 2025 《计算领域高质量科技期刊分级目录》 (published 2025-04-16: 19 T1 + 22 T2 + 27 T3 = 68 journals)
# Verified missing upstream entry (Astra P1-5): 《中国图象图形学报》 (CN 11-3758/TB, T2, zh, #22 in official T2 list)
VERIFIED_MISSING_CN_ENTRIES = [
    {"zh": "中国图象图形学报", "en": "", "tier": "T2", "lang": "zh"},
]

# Verified ISSNs & official English title aliases for English-edition CCF 2025 journals (Astra P0-5, P1-4, P1-5)
VERIFIED_EN_CN_METADATA: dict[str, dict] = {
    "Journal of Computer Science and Technology": {
        "issns": ["1000-9000", "1860-4749"],
        "ambiguousEnName": True,  # Collides with Argentine ESCI journal (1666-6046 / 1666-6038)
    },
    "SCIENTIA SINICA Informationis": {
        "en": "Science China Information Sciences",
        "enAliases": ["SCIENTIA SINICA Informationis"],
        "issns": ["1674-733X", "1869-1919"],
    },
    "Journal of Automatica Sinica": {
        "en": "IEEE/CAA Journal of Automatica Sinica",
        "enAliases": ["Journal of Automatica Sinica"],
        "issns": ["2329-9266", "2329-9274"],
    },
    "ZTE Communications": {
        "issns": ["1673-5188"],
    },
    "Cybersecurity": {
        "issns": ["2523-3246"],
    },
    "Big Data Mining and Analytics": {
        "issns": ["2096-0654"],
    },
    "Chinese Journal of Electronics": {
        "issns": ["1022-4653", "2075-5597"],
    },
    "Frontiers of Computer Science": {
        "issns": ["2095-2228", "2095-2236"],
    },
    "Frontiers of Information Technology and Electronic Engineering": {
        "issns": ["2095-9184", "2095-9230"],
    },
    "China Communications": {
        "issns": ["1673-5447"],
    },
    "Journal of Computational Mathematics": {
        "issns": ["0254-9409", "1991-7139"],
    },
    "Virtual Reality and Intelligent Hardware": {
        "issns": ["2096-5796"],
    },
    "Optoelectronics Letters": {
        "issns": ["1673-1905", "1993-5013"],
    },
    "Quantitative Biology": {
        "issns": ["2095-4689", "2095-4697"],
    },
    "Visual Computing for Industry, Biomedicine, and Art": {
        "issns": ["2524-4442"],
    },
}


def is_valid_issn(issn: str) -> bool:
    m = re.fullmatch(r"(\d{4})-(\d{3})([\dX])", (issn or "").strip().upper())
    if not m:
        return False
    digits = m.group(1) + m.group(2)
    total = sum(int(d) * (8 - i) for i, d in enumerate(digits))
    rem = (11 - (total % 11)) % 11
    expected = "X" if rem == 10 else str(rem)
    return m.group(3) == expected

# Official CAS International Journal Warning Lists (published by National Science Library, CAS)
# Note: Per official CAS policy, lists across years are NOT cumulative; we display exact year tags.
CAS_WARNINGS = [
    # 2025 (published 2025-03-19, 5 journals)
    {"year": 2025, "name": "Wireless Personal Communications", "issn": "0929-6212", "reason": "论文工厂"},
    {"year": 2025, "name": "Natural Resources Forum", "issn": "0165-0203", "reason": "论文工厂"},
    {"year": 2025, "name": "Computers & Electrical Engineering", "issn": "0045-7906", "reason": "论文工厂"},
    {"year": 2025, "name": "Numerical Heat Transfer Part A-Applications", "issn": "1040-7782", "reason": "论文工厂"},
    {"year": 2025, "name": "Scalable Computing-Practice and Experience", "issn": "1895-1767", "reason": "论文工厂"},
    # 2024 (published 2024-02-19, 24 journals)
    {"year": 2024, "name": "Cancers", "issn": "2072-6694", "reason": "引用操纵"},
    {"year": 2024, "name": "Diagnostics", "issn": "2075-4418", "reason": "引用操纵"},
    {"year": 2024, "name": "Environmental Science and Pollution Research", "issn": "0944-1344", "reason": "引用操纵、论文工厂"},
    {"year": 2024, "name": "Fuel", "issn": "0016-2361", "reason": "引用操纵"},
    {"year": 2024, "name": "Journal of Clinical Medicine", "issn": "2077-0383", "reason": "引用操纵"},
    {"year": 2024, "name": "Journal of Personalized Medicine", "issn": "2075-4426", "reason": "引用操纵"},
    {"year": 2024, "name": "Radiologia Medica", "issn": "0033-8362", "reason": "引用操纵"},
    {"year": 2024, "name": "Bioengineered", "issn": "2165-5979", "reason": "论文工厂"},
    {"year": 2024, "name": "Connection Science", "issn": "0954-0091", "reason": "论文工厂"},
    {"year": 2024, "name": "Multimedia Tools and Applications", "issn": "1380-7501", "reason": "论文工厂"},
    {"year": 2024, "name": "Psychiatria Danubina", "issn": "0353-5053", "reason": "论文工厂"},
    {"year": 2024, "name": "Journal of Biobased Materials and Bioenergy", "issn": "1556-6560", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Journal of Biomaterials and Tissue Engineering", "issn": "2157-9083", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Journal of Biomedical Nanotechnology", "issn": "1550-7033", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Journal of Nanoelectronics and Optoelectronics", "issn": "1555-130X", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Journal of Sensors", "issn": "1687-725X", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Materials Express", "issn": "2158-5849", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Science of Advanced Materials", "issn": "1947-2935", "reason": "论文工厂、中国作者占比畸高"},
    {"year": 2024, "name": "Alternative Therapies in Health and Medicine", "issn": "1078-6791", "reason": "中国作者占比畸高"},
    {"year": 2024, "name": "CMES-Computer Modeling in Engineering & Sciences", "issn": "1526-1492", "reason": "中国作者占比畸高"},
    {"year": 2024, "name": "Experimental and Therapeutic Medicine", "issn": "1792-0981", "reason": "中国作者占比畸高"},
    {"year": 2024, "name": "Frontiers in Energy Research", "issn": "2296-598X", "reason": "中国作者占比畸高"},
    {"year": 2024, "name": "Mathematical Biosciences and Engineering", "issn": "1547-1063", "reason": "中国作者占比畸高"},
    {"year": 2024, "name": "Tropical Journal of Pharmaceutical Research", "issn": "1596-5996", "reason": "中国作者占比畸高"},
]


def fetch_text(url: str) -> str:
    ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={"User-Agent": "scholar-triage-builder/1.3"})
    with urllib.request.urlopen(req, timeout=20, context=ctx) as resp:
        return resp.read().decode("utf-8", errors="replace")


def build_cn() -> None:
    md = fetch_text(CCF_CN_2025_URL)
    journals: list[dict] = []
    for line in md.splitlines():
        line = line.strip()
        if not line.startswith("|") or line.startswith("|---"):
            continue
        parts = [p.strip() for p in line.strip("|").split("|")]
        if len(parts) < 4 or parts[0] == "期刊中文名称":
            continue
        zh, en, tier, lang_cn = parts[0], parts[1], parts[2], parts[3]
        if tier not in ("T1", "T2", "T3"):
            continue
        lang = "en" if "英" in lang_cn else "zh"
        en_clean = "" if en in ("-", "—", "") else en
        entry: dict = {
            "zh": zh,
            "en": en_clean,
            "tier": tier,
            "lang": lang,
        }
        if lang == "en" and en_clean in VERIFIED_EN_CN_METADATA:
            meta = VERIFIED_EN_CN_METADATA[en_clean]
            if meta.get("en"):
                entry["en"] = meta["en"]
            if meta.get("enAliases"):
                entry["enAliases"] = meta["enAliases"]
            if meta.get("issns"):
                for issn in meta["issns"]:
                    if not is_valid_issn(issn):
                        raise ValueError(f"Invalid ISSN in VERIFIED_EN_CN_METADATA: {issn} ({en_clean})")
                entry["issns"] = meta["issns"]
            if meta.get("ambiguousEnName"):
                entry["ambiguousEnName"] = True
        journals.append(entry)

    # Patch verified missing official 2025 entries if absent from upstream Markdown
    for missing in VERIFIED_MISSING_CN_ENTRIES:
        if not any(j["zh"] == missing["zh"] and j["lang"] == missing["lang"] for j in journals):
            journals.append(dict(missing))

    counts = {
        "T1": sum(1 for j in journals if j["tier"] == "T1"),
        "T2": sum(1 for j in journals if j["tier"] == "T2"),
        "T3": sum(1 for j in journals if j["tier"] == "T3"),
        "zh": sum(1 for j in journals if j["lang"] == "zh"),
        "en": sum(1 for j in journals if j["lang"] == "en"),
    }
    # Official CCF 2025-04-16 counts: T1=19, T2=22, T3=27, total=68
    if (counts["T1"], counts["T2"], counts["T3"], len(journals)) != (19, 22, 27, 68):
        raise RuntimeError(f"CCF 2025 CN journal count mismatch (expected 19/22/27=68): {counts} total={len(journals)}")

    payload = json.dumps(journals, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out = {
        "meta": {
            "source": "CCF 计算领域高质量科技期刊分级目录 (2025-04-16 官方 68 刊: T1 19 / T2 22 / T3 27，严格区分中文/英文版)",
            "edition": "2025",
            "updatedAt": date.today().isoformat(),
            "license": "Public CCF catalog metadata",
            "journalCount": len(journals),
            "counts": counts,
            "checksum": "sha256:" + hashlib.sha256(payload).hexdigest(),
        },
        "journals": journals,
    }
    CN_OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {CN_OUT} ({len(journals)} entries): {out['meta']['counts']}")


def build_warnings() -> None:
    for e in CAS_WARNINGS:
        if not is_valid_issn(e["issn"]):
            raise ValueError(f"Invalid ISSN in CAS_WARNINGS: {e}")
    payload = json.dumps(CAS_WARNINGS, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out = {
        "meta": {
            "source": "中国科学院文献情报中心《国际期刊预警名单》（2025年5本 + 2024年24本；历年名单不合并使用，界面显式标注年份）",
            "editions": [2025, 2024],
            "latestYear": 2025,
            "updatedAt": date.today().isoformat(),
            "license": "Public CAS announcement metadata",
            "entryCount": len(CAS_WARNINGS),
            "checksum": "sha256:" + hashlib.sha256(payload).hexdigest(),
        },
        "entries": CAS_WARNINGS,
    }
    WARN_OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {WARN_OUT} ({len(CAS_WARNINGS)} entries)")


if __name__ == "__main__":
    build_cn()
    build_warnings()
