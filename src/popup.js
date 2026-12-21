(async () => {
  const toggleEnabled = document.getElementById('toggle-enabled');
  const toggleAutoTr = document.getElementById('toggle-auto-tr');
  const statVenues = document.getElementById('stat-venues');
  const statVisited = document.getElementById('stat-visited');
  const statRead = document.getElementById('stat-read');
  const metaLine = document.getElementById('meta-line');
  const btnWebvpn = document.getElementById('btn-webvpn');
  const btnOptions = document.getElementById('btn-options');

  let webvpnUrl = '';

  async function init() {
    try {
      const [setRes, telRes] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }),
        chrome.runtime.sendMessage({ type: 'GET_TELEMETRY' }),
      ]);

      if (setRes?.ok && setRes.settings) {
        toggleEnabled.checked = Boolean(setRes.settings.enabled);
        toggleAutoTr.checked = Boolean(setRes.settings.autoTranslateWhenReady);
        webvpnUrl = setRes.settings.webvpnPortalUrl || webvpnUrl;
      }

      if (telRes?.ok) {
        statVenues.textContent = String(telRes.meta?.venueCount ?? '-');
        statVisited.textContent = String(telRes.storage?.visitedCount ?? 0);
        statRead.textContent = String(telRes.storage?.readCount ?? 0);
        if (telRes.storage?.corrupted) {
          metaLine.textContent = '⚠️ 本地阅读记录损坏，请前往设置页导出原始备份';
        } else {
          const kb = ((telRes.storage?.bytesUsed || 0) / 1024).toFixed(1);
          const cacheCount = telRes.cache?.count ?? 0;
          const crOn = setRes?.settings?.enableCrossrefEnrich !== false;
          const netNote = crOn ? '离线匹配 + Scholar 截断按需查 CrossRef（可关）' : '纯离线模式（已关闭 CrossRef 补全）';
          metaLine.textContent = `${netNote} · 存储 ${kb} KB (${telRes.storage?.usagePercent ?? 0}%) · 译文缓存 ${cacheCount} 条`;
        }
      }
    } catch (err) {
      metaLine.textContent = `状态读取失败：${err?.message || String(err)}`;
    }
  }

  async function saveToggle(inputEl, key) {
    const nextVal = inputEl.checked;
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'SAVE_SETTINGS',
        patch: { [key]: nextVal },
      });
      if (!resp?.ok) {
        inputEl.checked = !nextVal;
        metaLine.textContent = `保存失败：${resp?.error || '未知错误'}`;
      }
    } catch (err) {
      inputEl.checked = !nextVal;
      metaLine.textContent = `保存失败：${err?.message || String(err)}`;
    }
  }

  toggleEnabled.addEventListener('change', () => saveToggle(toggleEnabled, 'enabled'));
  toggleAutoTr.addEventListener('change', () => saveToggle(toggleAutoTr, 'autoTranslateWhenReady'));

  btnWebvpn.addEventListener('click', () => {
    if (webvpnUrl && /^https?:\/\//i.test(webvpnUrl)) {
      chrome.tabs.create({ url: webvpnUrl });
    } else {
      chrome.runtime.openOptionsPage();
    }
  });

  btnOptions.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  init();
})();
