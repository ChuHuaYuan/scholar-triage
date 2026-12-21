/**
 * Microsoft Edge on-device Translator API wrapper (hardened against Astra P1-5):
 * - Zero cloud/third-party fallback: strictly local on-device translation.
 * - Preserves transient user activation by invoking `Translator.create()` FIRST when
 *   `allowDownload: true` (BEFORE any async SW/IDB cache reads!).
 * - Handles `NotAllowedError` cleanly, computes progress via `loaded / total`, and
 *   reports failure honestly when all translate() calls fail (never shows `译 ✓` on total failure).
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  let cachedTargetLang = null;
  let lastAvailability = null;
  let translatorInstance = null;
  let creatingPromise = null;

  function getApi() {
    const api = globalThis.Translator || (typeof window !== 'undefined' ? window.Translator : null);
    if (api && typeof api.availability === 'function' && typeof api.create === 'function') {
      return api;
    }
    return null;
  }

  function isMostlyChinese(text) {
    if (!text) return false;
    const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    return cjk >= 4 && cjk / text.length >= 0.3;
  }

  function makeCacheKey(title) {
    return `en2zh:${String(title || '').trim().replace(/\s+/g, ' ').slice(0, 320)}`;
  }

  function computePercent(ev) {
    if (!ev || typeof ev.loaded !== 'number' || !Number.isFinite(ev.loaded)) return null;
    if (typeof ev.total === 'number' && Number.isFinite(ev.total) && ev.total > 0) {
      return Math.max(0, Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
    }
    if (ev.loaded >= 0 && ev.loaded <= 1) {
      return Math.round(ev.loaded * 100);
    }
    return null;
  }

  async function checkAvailability() {
    const api = getApi();
    if (!api) {
      lastAvailability = {
        status: 'unavailable',
        targetLanguage: null,
        reason: '当前页面内容脚本上下文未暴露 Edge 原生 Translator API（需 Edge 148+ 桌面版且未被站点策略禁用）',
      };
      return lastAvailability;
    }

    const candidates = cachedTargetLang ? [cachedTargetLang] : ['zh-Hans', 'zh'];
    for (const targetLanguage of candidates) {
      try {
        const status = await api.availability({
          sourceLanguage: 'en',
          targetLanguage,
        });
        if (status && status !== 'unavailable') {
          cachedTargetLang = targetLanguage;
          lastAvailability = { status, targetLanguage, reason: '' };
          return lastAvailability;
        }
      } catch {
        // try next tag
      }
    }

    lastAvailability = {
      status: 'unavailable',
      targetLanguage: null,
      reason: '当前 Edge 设备、语言包或站点策略不支持本地英中翻译模型',
    };
    return lastAvailability;
  }

  function createSessionNow(targetLanguage, onProgress) {
    if (translatorInstance) return Promise.resolve(translatorInstance);
    if (!creatingPromise) {
      const api = getApi();
      if (!api) return Promise.reject(new Error('Translator API unavailable'));
      creatingPromise = api
        .create({
          sourceLanguage: 'en',
          targetLanguage: targetLanguage || cachedTargetLang || 'zh-Hans',
          monitor(m) {
            if (!m || typeof m.addEventListener !== 'function') return;
            m.addEventListener('downloadprogress', (ev) => {
              if (typeof onProgress === 'function') onProgress(computePercent(ev));
            });
          },
        })
        .then((inst) => {
          translatorInstance = inst;
          creatingPromise = null;
          return inst;
        })
        .catch((err) => {
          creatingPromise = null;
          throw err;
        });
    }
    return creatingPromise;
  }

  /**
   * Call synchronously inside click handler when `allowDownload: true` so transient
   * user activation is consumed immediately before any SW/IDB awaits.
   */
  async function ensureTranslator({ allowDownload = false, onProgress = null } = {}) {
    if (translatorInstance) {
      return { ok: true, status: 'available', translator: translatorInstance };
    }

    const api = getApi();
    if (!api) {
      return {
        ok: false,
        status: 'unavailable',
        reason: '当前页面内容脚本上下文未暴露 Edge 原生 Translator API',
      };
    }

    // P1-5 & P2-11 FIX: Inside a user click (`allowDownload: true`), invoke Translator.create()
    // immediately — even on cold start before `lastAvailability` has resolved — so transient user
    // activation is NEVER lost behind an `await api.availability()` round-trip!
    if (allowDownload && (!lastAvailability || lastAvailability.status !== 'unavailable')) {
      const preferredLang = lastAvailability?.targetLanguage || cachedTargetLang || 'zh-Hans';
      try {
        const inst = await createSessionNow(preferredLang, onProgress);
        cachedTargetLang = preferredLang;
        lastAvailability = { status: 'available', targetLanguage: preferredLang, reason: '' };
        return { ok: true, status: 'available', translator: inst };
      } catch (err) {
        if (err?.name === 'NotAllowedError') {
          return {
            ok: false,
            status: 'activation_required',
            reason: '浏览器需要直接点击激活以确认下载本地翻译模型，请再点一次「译」按钮',
          };
        }
        // Only fall through to checkAvailability() on cold start when language tag might be 'zh'
        if (lastAvailability) {
          return {
            ok: false,
            status: 'error',
            reason: `本地翻译模型初始化失败：${err?.message || String(err)}`,
          };
        }
      }
    }

    const avail = await checkAvailability();
    if (avail.status === 'unavailable') {
      return { ok: false, status: 'unavailable', reason: avail.reason };
    }
    if (avail.status === 'downloadable' && !allowDownload) {
      return {
        ok: false,
        status: 'downloadable',
        reason: '首次使用需点击「译」按钮下载 Edge 本地英中翻译模型（仅下载一次，此后离线）',
      };
    }

    try {
      const inst = await createSessionNow(avail.targetLanguage, onProgress);
      return { ok: true, status: 'available', translator: inst };
    } catch (err) {
      if (err?.name === 'NotAllowedError') {
        return {
          ok: false,
          status: 'activation_required',
          reason: '浏览器需要直接点击激活以确认下载本地翻译模型，请再点一次「译」按钮',
        };
      }
      return {
        ok: false,
        status: 'error',
        reason: `本地翻译模型初始化失败：${err?.message || String(err)}`,
      };
    }
  }

  /**
   * Translate an array of { paperId, title } items individually using cache + Edge local model.
   */
  async function translateTitles(
    items,
    { allowDownload = false, signal = null, onProgress = null, onItem = null } = {}
  ) {
    const eligible = items
      .filter((it) => it && it.title && !isMostlyChinese(it.title))
      .map((it) => ({ paperId: it.paperId, title: it.title.trim(), key: makeCacheKey(it.title) }));

    if (eligible.length === 0) {
      return { ok: true, status: 'available', translatedCount: 0, cachedCount: 0, failedCount: 0 };
    }

    // P1-5 FIX: When triggered by a user click (`allowDownload: true`), kick off session creation
    // immediately while transient user activation is still fresh, in parallel with cache lookup!
    const preflightTranslatorPromise = allowDownload
      ? ensureTranslator({ allowDownload: true, onProgress })
      : null;

    let cachedMap = {};
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'GET_TRANSLATIONS',
        keys: eligible.map((e) => e.key),
      });
      if (resp?.ok && resp.translations) {
        cachedMap = resp.translations;
      }
    } catch {
      // SW cache read failure is non-fatal
    }

    if (signal?.aborted) return { ok: false, status: 'aborted' };

    const missing = [];
    let cachedCount = 0;
    for (const item of eligible) {
      if (cachedMap[item.key]) {
        cachedCount++;
        if (typeof onItem === 'function') onItem(item.paperId, cachedMap[item.key]);
      } else {
        missing.push(item);
      }
    }

    if (missing.length === 0) {
      return { ok: true, status: 'available', translatedCount: 0, cachedCount, failedCount: 0 };
    }

    const ready = preflightTranslatorPromise
      ? await preflightTranslatorPromise
      : await ensureTranslator({ allowDownload: false, onProgress });
    if (!ready.ok) {
      return { ...ready, cachedCount, translatedCount: 0, failedCount: missing.length };
    }

    const toStore = [];
    let translatedCount = 0;
    let failedCount = 0;
    for (const item of missing) {
      if (signal?.aborted) break;
      try {
        const zh = await ready.translator.translate(item.title);
        const cleanZh = String(zh || '').trim();
        if (cleanZh) {
          translatedCount++;
          toStore.push({ key: item.key, zh: cleanZh });
          if (typeof onItem === 'function') onItem(item.paperId, cleanZh);
        } else {
          failedCount++;
        }
      } catch {
        failedCount++;
      }
    }

    if (toStore.length > 0) {
      try {
        await chrome.runtime.sendMessage({ type: 'PUT_TRANSLATIONS', entries: toStore });
      } catch {
        // non-fatal
      }
    }

    // P1-5 FIX: Never report ok: true when every title translation failed!
    if (translatedCount === 0 && cachedCount === 0 && failedCount > 0) {
      return {
        ok: false,
        status: 'error',
        translatedCount: 0,
        cachedCount: 0,
        failedCount,
        reason: `本地翻译全部失败（${failedCount} 篇），请确认 Edge 本地翻译模型可用`,
      };
    }

    return { ok: true, status: 'available', translatedCount, cachedCount, failedCount };
  }

  NS.EdgeTranslator = {
    checkAvailability,
    ensureTranslator,
    translateTitles,
    isMostlyChinese,
  };
})();
