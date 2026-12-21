# Third-Party & Data Notices

- **CCF 2026 Venue Index (`data/ccf-2026.json`)**: Incorporates DBLP key mappings cross-verified against [WenyanLiu/CCFrank4dblp](https://github.com/WenyanLiu/CCFrank4dblp) (MIT License) and publicly published CCF 7th Edition (2026) catalog metadata.
- **CCF 2025 Chinese High-Quality Journal Directory (`data/cn-journals.json`)**: Publicly announced 68-journal T1/T2/T3 catalog metadata (2025-04-16).
- **CAS International Journal Warning List (`data/warning-journals.json`)**: Publicly announced year-stamped CAS warning lists (2025 & 2024, non-cumulative).
- **Commercial / Licensed Journal Metrics (NOT Bundled)**: Clarivate JCR Impact Factor and CAS Partition Table exports are NOT distributed in this repository. Users who hold lawful local CSV exports may optionally build a personal local-only `data/sci-journals.json` (excluded via `.gitignore`) using `scripts/build_sci_local.py`.
