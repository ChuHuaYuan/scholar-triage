(async () => {
  const $ = (id) => document.getElementById(id);
  const statusMsg = $('status-msg');
  let isCorrupted = false;

  function setStatus(text, isError = false) {
    statusMsg.textContent = text;
    statusMsg.style.color = isError ? '#b42318' : '#067647';
  }

  function computePercent(ev) {
    if (!ev || typeof ev.loaded !== 'number' || !Number.isFinite(ev.loaded)) return null;
    if (typeof ev.total === 'number' && Number.isFinite(ev.total) && ev.total > 0) {
      return Math.max(0, Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
    }
    if (ev.loaded >= 0 && ev.loaded <= 1) return Math.round(ev.loaded * 100);
    return null;
  }

  async function refreshTelemetry() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_TELEMETRY' });
    if (!res?.ok) {
      $('telemetry-box').textContent = `读取元信息失败：${res?.error || '未知错误'}`;
      return;
    }
    const m = res.meta || {};
    const sm = res.sciMeta || null;
    const s = res.storage || {};
    const c = res.cache || {};
    isCorrupted = Boolean(s.corrupted);

    const lines = [
      `CCF 数据集: ${m.source || 'CCF 2026'}`,
      `CCF 统计: 共 ${m.venueCount || 0} 条 (A:${m.counts?.A || 0}, B:${m.counts?.B || 0}, C:${m.counts?.C || 0}) · 校验和 ${(m.checksum || '').slice(0, 24)}…`,
      sm
        ? `SCI 本地库: 共 ${sm.journalCount || 0} 刊 (CAS 2025 1区:${sm.counts?.cas1 || 0}, Top:${sm.counts?.casTop || 0}, JCR24:${sm.counts?.withJcrQ || 0})`
        : 'SCI 本地库: 未加载（可运行 scripts/build_sci_local.py 生成）',
      `storage.local 占用: ${((s.bytesUsed || 0) / 1024).toFixed(2)} KB / ${((s.quotaBytes || 0) / 1024 / 1024).toFixed(0)} MiB (${s.usagePercent || 0}%)`,
      isCorrupted
        ? '⚠️ 阅读资产存储状态：结构损坏（已阻止自动覆盖，请点击“导出阅读记录 JSON”保存原始数据）'
        : `阅读资产: 已访问 ${s.visitedCount || 0} 篇 · 手动已读 ${s.readCount || 0} 篇 · 总记录 ${s.totalRecords || 0} 条`,
      `IndexedDB 缓存: 译文 ${c.count || 0} 条 (${((c.bytes || 0) / 1024).toFixed(1)} KB) · CrossRef 补全 ${c.crossrefCount || 0} 条 (${((c.crossrefBytes || 0) / 1024).toFixed(1)} KB)`,
    ];
    $('telemetry-box').textContent = lines.join('\n');
    $('btn-export').textContent = isCorrupted ? '导出原始损坏数据备份 JSON' : '导出阅读记录 JSON';
  }

  async function checkEdgeTranslator(triggerDownload = false) {
    const el = $('tr-status');
    const api = globalThis.Translator || window.Translator;
    if (!api || typeof api.availability !== 'function') {
      el.textContent = '不可用：当前扩展设置页上下文未暴露原生 Translator API（需 Edge 148+ 桌面版）';
      return;
    }
    let targetLang = 'zh-Hans';
    let avail = 'unavailable';
    for (const lang of ['zh-Hans', 'zh']) {
      try {
        const s = await api.availability({ sourceLanguage: 'en', targetLanguage: lang });
        if (s && s !== 'unavailable') {
          avail = s;
          targetLang = lang;
          break;
        }
      } catch {
        // try next
      }
    }

    if (avail === 'available') {
      el.textContent = `扩展页检测已就绪（en -> ${targetLang}，实际网页翻译以目标学术页内容脚本上下文状态为准）`;
      return;
    }
    if (avail === 'downloadable') {
      if (!triggerDownload) {
        el.textContent = `扩展页检测支持本地翻译（en -> ${targetLang}），尚未下载模型；点击右侧按钮或页面内「译」即可触发下载`;
        return;
      }
      el.textContent = '正在下载 Edge 本地英中翻译模型…';
      try {
        await api.create({
          sourceLanguage: 'en',
          targetLanguage: targetLang,
          monitor(m) {
            m?.addEventListener?.('downloadprogress', (ev) => {
              const pct = computePercent(ev);
              el.textContent = pct !== null ? `正在下载 Edge 本地模型：${pct}%` : '正在下载本地模型…';
            });
          },
        });
        el.textContent = `扩展页本地模型已下载就绪（en -> ${targetLang}）`;
        setStatus('Edge 本地翻译模型已准备就绪');
      } catch (err) {
        el.textContent = `下载失败：${err?.message || String(err)}`;
        setStatus(`下载失败：${err?.message || String(err)}`, true);
      }
      return;
    }
    if (avail === 'downloading') {
      el.textContent = '本地翻译模型正在后台下载中…';
      return;
    }
    el.textContent = '当前设备或策略暂不支持本地 en -> zh 模型（扩展绝不会静默外发标题到第三方）';
  }

  // P0-4 FIX: Only report success when resp?.ok === true; revert control on failure!
  async function savePatch(patch, revertFn = null) {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', patch });
      if (!resp?.ok) {
        if (typeof revertFn === 'function') revertFn();
        setStatus(`保存失败：${resp?.error || '未知错误'}`, true);
        return false;
      }
      setStatus('设置已保存');
      return true;
    } catch (err) {
      if (typeof revertFn === 'function') revertFn();
      setStatus(`保存失败：${err?.message || String(err)}`, true);
      return false;
    }
  }

  function bindCheckbox(id, key) {
    const el = $(id);
    el.addEventListener('change', () => {
      const next = el.checked;
      savePatch({ [key]: next }, () => {
        el.checked = !next;
      });
    });
  }

  async function init() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    const s = res?.ok && res.settings ? res.settings : {};
    $('opt-enabled').checked = Boolean(s.enabled);
    $('opt-sci').checked = s.showSciBadges !== false;
    $('opt-jcr-if').checked = s.showJcrIf !== false;
    $('opt-crossref').checked = s.enableCrossrefEnrich !== false;
    $('opt-probable').checked = Boolean(s.showProbableBadges);
    $('opt-ambiguous').checked = Boolean(s.showAmbiguousBadges);
    $('opt-visited').checked = Boolean(s.showVisitedTag);
    $('opt-code').checked = Boolean(s.showCodeBadge);
    $('opt-auto-tr').checked = Boolean(s.autoTranslateWhenReady);
    $('opt-campus').checked = Boolean(s.showCampusLinks);
    let lastWebvpn = s.webvpnPortalUrl || '';
    $('opt-webvpn').value = lastWebvpn;

    bindCheckbox('opt-enabled', 'enabled');
    bindCheckbox('opt-sci', 'showSciBadges');
    bindCheckbox('opt-jcr-if', 'showJcrIf');
    bindCheckbox('opt-crossref', 'enableCrossrefEnrich');
    bindCheckbox('opt-probable', 'showProbableBadges');
    bindCheckbox('opt-ambiguous', 'showAmbiguousBadges');
    bindCheckbox('opt-visited', 'showVisitedTag');
    bindCheckbox('opt-code', 'showCodeBadge');
    bindCheckbox('opt-auto-tr', 'autoTranslateWhenReady');
    bindCheckbox('opt-campus', 'showCampusLinks');

    $('opt-webvpn').addEventListener('change', async (e) => {
      const val = e.target.value;
      const ok = await savePatch({ webvpnPortalUrl: val }, () => {
        e.target.value = lastWebvpn;
      });
      if (ok) lastWebvpn = val;
    });

    $('btn-check-tr').addEventListener('click', () => checkEdgeTranslator(true));

    $('btn-clear-cache').addEventListener('click', async () => {
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'CLEAR_TRANSLATION_CACHE' });
        if (!resp?.ok) return setStatus(`清空译文缓存失败：${resp?.error || '未知错误'}`, true);
        await refreshTelemetry();
        setStatus('已清空 IndexedDB 译文缓存（保留 CrossRef 缓存）');
      } catch (err) {
        setStatus(`清空译文缓存失败：${err?.message || String(err)}`, true);
      }
    });

    $('btn-clear-cr-cache').addEventListener('click', async () => {
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'CLEAR_CROSSREF_CACHE' });
        if (!resp?.ok) return setStatus(`清空 CrossRef 缓存失败：${resp?.error || '未知错误'}`, true);
        await refreshTelemetry();
        setStatus('已清空 IndexedDB CrossRef 补全缓存');
      } catch (err) {
        setStatus(`清空 CrossRef 缓存失败：${err?.message || String(err)}`, true);
      }
    });

    $('btn-export').addEventListener('click', async () => {
      try {
        const action = isCorrupted ? 'EXPORT_RAW_READING' : 'EXPORT_READING';
        const exp = await chrome.runtime.sendMessage({ type: action });
        if (!exp?.ok) return setStatus(`导出失败：${exp?.error || '未知错误'}`, true);
        const blob = new Blob([JSON.stringify(exp.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `scholar-triage-${isCorrupted ? 'raw-backup' : 'reading'}-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus(isCorrupted ? '已导出损坏存储的原始 JSON 备份' : '阅读资产已导出为 JSON');
      } catch (err) {
        setStatus(`导出失败：${err?.message || String(err)}`, true);
      }
    });

    $('btn-import').addEventListener('click', () => $('file-import').click());
    $('file-import').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.size > 12 * 1024 * 1024) {
        setStatus('导入失败：文件超过 12 MB 上限', true);
        e.target.value = '';
        return;
      }
      try {
        const parsed = JSON.parse(await file.text());
        const imp = await chrome.runtime.sendMessage({ type: 'IMPORT_READING', data: parsed });
        if (!imp?.ok) return setStatus(`导入失败：${imp?.error || '未知错误'}`, true);
        await refreshTelemetry();
        setStatus(`成功导入并合并 ${imp.importedCount} 条阅读记录`);
      } catch (err) {
        setStatus(`导入失败：${err?.message || String(err)}`, true);
      }
      e.target.value = '';
    });

    $('btn-clear-reading').addEventListener('click', async () => {
      if (!confirm('确认清空全部已访问/已读记录？建议先点击“导出阅读记录 JSON”备份。')) return;
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'CLEAR_READING' });
        if (!resp?.ok) return setStatus(`清空失败：${resp?.error || '未知错误'}`, true);
        await refreshTelemetry();
        setStatus('阅读记录已清空');
      } catch (err) {
        setStatus(`清空失败：${err?.message || String(err)}`, true);
      }
    });

    await Promise.all([refreshTelemetry(), checkEdgeTranslator(false)]);
  }

  init();
})();
