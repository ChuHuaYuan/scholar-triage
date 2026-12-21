# ScholarTriage (v1.3.0)

离线优先、零登录、零 VIP、零追踪、最小权限（仅 `storage` + `https://api.crossref.org/*`）的 Microsoft Edge / Chromium MV3 学术论文挑货器。

> **定位说明**：个人自用顺手开源的科研工具，追求“宁可标待核，绝不乱标 CCF-A / 1区”。欢迎 Issue 与 PR；因 7 个学术网站前端结构随时可能改版，DOM 适配按需随缘维护。

## 核心能力
- **支持 7 大高频学术站**：Google Scholar、DBLP、arXiv (`/search`, `/list`, `/abs`)、IEEE Xplore、ACM Digital Library、Semantic Scholar、中国知网 (CNKI)。
- **四态防误识别与统一实体消歧引擎**（`src/core/venue-resolver.js`）：
  - **CCF 2026 第七版**（682 条，四态 `confirmed` / `probable` / `ambiguous` / `unknown`）：
    - 严格拦截非主会与非期刊/会议出版物（Poster / Demo / Short-Paper / WKSP / WiP / SRC / Findings / Companion / Technical Report / Book Chapter）；
    - 阻断真实非 CCF 期刊与 CCF 简称的碰撞（如 `IEEE Micro` 期刊不会误标为 `MICRO` 会议，MDPI `AI` / `IoT` 不会误标为 CCF 期刊）；
    - 保留 CCF 独立收录 Workshop 白名单（HotNets / HotOS / APNet / IWQoS 等）及 `PVLDB` 期刊载体映射；
    - 解析 DBLP proceedings 目录页的 `Short Papers` / `Posters` 分组标题；列表页无分组信息时在悬停提示中明确标注 `trackVerified: false`。
  - **CCF 2025 计算领域高质量科技期刊分级目录**（官方完整 68 刊：T1 19 / T2 22 / T3 27）：CNKI 按 `dbcode` 和资源列排除硕博论文/会议/报纸，并严格区分中文/英文版（如《中兴通讯技术》中文版 T3 vs 英文版 T2）。
  - **中科院国际期刊预警名单**（2025 年 5 刊 + 2024 年 24 刊）：显式标注年份且不跨年合并，与消歧后的期刊实体严格绑定。
  - **可选本地 SCI / JCR 分区索引**（本仓库**不内置**任何受版权限制的 JCR/中科院分区商业数据）：如果你持有合规的本地 CSV 导出表，可用 `scripts/build_sci_local.py` 在本机生成 gitignored 的 `data/sci-journals.json`（内置 ISO 3297 ISSN 校验位验证、同名异 ISSN 期刊防串并如 JCST 双刊、`<0.1` 影响因子区间保留）。
- **按需 CrossRef 元数据补全与安全 BibTeX**：
  - 默认仅对 Google Scholar 含 `...` 截断的论文卡片向 `api.crossref.org` 发送「标题 + 首作者姓氏 + 年份」（限速 ≤ 2 req/s，最大并发 2，30 天本地缓存，设置页可一键关闭切回纯离线模式）；
  - 强制作品类型白名单（仅 `journal-article` 与 `proceedings-article` 参与正式评级），严格校验第一作者、年份、DOI、版本号（`Part I` ≠ `Part V`）与多候选并列歧义；
  - 一键复制 BibTeX（校验括号平衡与 DOI 一致性，剪贴板失活时弹出 Shadow DOM 可复制框）。
- **绝不搬动原网页 DOM**：左下角可拖动 Shadow DOM 工具栏 + 独立排序与挑货抽屉（单维度稳定排序、滚回原卡片定位）。
- **Edge 原生端侧本地翻译**：直接调用 Microsoft Edge 148+ 内置 `Translator API` 离线翻译英文标题，绝不向第三方云端外发研究标题。
- **跨站阅读资产**：区分自动「已访问」与手动「已读」，冲突强键严格隔离，支持无损 JSON 导出/导入与损坏存储防覆盖保护。
- **校园正版入口（官方门户 + CARSI）**：绝不硬编码任何高校私有密钥；支持在设置页自填本校官方 WebVPN 门户地址，或直接走 IEEE / ACM 官方 CARSI 机构登录。

## 安装方式（Edge / Chrome 加载已解压扩展）
1. 克隆或下载本仓库到本地目录（例如 `scholar-triage`）：
   ```bash
   git clone https://github.com/ChuHuaYuan/scholar-triage.git
   ```
2. 打开 `edge://extensions/`（或 `chrome://extensions/`），开启 **开发人员模式**；
3. 点击 **加载解压缩的扩展**，选择 `scholar-triage` 根目录；
4. 访问任意受支持学术站，即可在页面左下角看到可拖动工具栏与论文徽章；如需本校 WebVPN 入口，可在扩展设置页填写。

## 可选：导入本机合规 SCI / JCR CSV
仓库默认只打包可公开的 CCF 2026、CCF 2025 中文高质量 68 刊与中科院公开预警名单。若你在本机持有合规的分区/JCR CSV 导出文件，可离线编译本机索引（输出文件已在 `.gitignore` 中排除）：

```bash
python scripts/build_sci_local.py --cas path/to/cas_2025.csv --jcr path/to/jcr_2024.csv
```

编译完成后在 `edge://extensions/` 刷新扩展即可生效。

## 运行测试与重编公开目录
```bash
npm test
# 重编可公开的 CCF 2026 / 中文高质量期刊 / 预警目录
python scripts/build_ccf_2026.py
python scripts/build_cn_and_warnings.py
```

## 致谢与许可
- 代码采用 [MIT License](LICENSE)。
- CCF 2026 DBLP 键映射交叉核验参考了 MIT 协议项目 [WenyanLiu/CCFrank4dblp](https://github.com/WenyanLiu/CCFrank4dblp)。
