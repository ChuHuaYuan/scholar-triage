/**
 * chrome.storage.local wrapper (hardened against Astra P0-5 & P1-6):
 * - Settings writes use an independent, recoverable serial queue with strict field whitelist.
 * - Reading store auto-rebuilds missing/broken indexes from valid `records`; if storage is
 *   unrecoverably corrupted, throws `CorruptedReadingStoreError` and NEVER silently overwrites!
 */

import { areIndexesConsistent, createEmptyReadingStore, rebuildIndexes } from './identity.js';

export const SETTINGS_KEY = 'cs_settings_v1';
export const READING_KEY = 'cs_reading_v1';

export const DEFAULT_SETTINGS = {
  enabled: true,
  autoTranslateWhenReady: false,
  enableCrossrefEnrich: true,
  showSciBadges: true,
  showJcrIf: true,
  showProbableBadges: true,
  showAmbiguousBadges: true,
  showVisitedTag: true,
  showCodeBadge: true,
  showCampusLinks: true,
  webvpnPortalUrl: '',
  institutionName: '',
};

const BOOL_SETTING_KEYS = [
  'enabled',
  'autoTranslateWhenReady',
  'enableCrossrefEnrich',
  'showSciBadges',
  'showJcrIf',
  'showProbableBadges',
  'showAmbiguousBadges',
  'showVisitedTag',
  'showCodeBadge',
  'showCampusLinks',
];

export class CorruptedReadingStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CorruptedReadingStoreError';
  }
}

let settingsWriteQueue = Promise.resolve();

export function sanitizePortalUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    // invalid URL -> clear
  }
  return '';
}

export function sanitizeSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {};
  const clean = {};
  for (const key of BOOL_SETTING_KEYS) {
    if (typeof patch[key] === 'boolean') {
      clean[key] = patch[key];
    }
  }
  if (typeof patch.webvpnPortalUrl === 'string') {
    clean.webvpnPortalUrl = sanitizePortalUrl(patch.webvpnPortalUrl);
  }
  if (typeof patch.institutionName === 'string') {
    clean.institutionName = patch.institutionName.trim().slice(0, 120);
  }
  return clean;
}

export async function loadSettings() {
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = res?.[SETTINGS_KEY];
  const clean = sanitizeSettingsPatch(raw);
  return {
    ...DEFAULT_SETTINGS,
    ...clean,
  };
}

export function saveSettings(patch) {
  const cleanPatch = sanitizeSettingsPatch(patch);
  const task = settingsWriteQueue.then(async () => {
    const current = await loadSettings();
    const next = { ...current, ...cleanPatch };
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
  // Recoverable queue: one failed write must NEVER poison subsequent writes
  settingsWriteQueue = task.catch(() => undefined);
  return task;
}

export async function loadReadingStore() {
  const res = await chrome.storage.local.get(READING_KEY);
  const raw = res?.[READING_KEY];
  if (raw === undefined || raw === null) {
    return createEmptyReadingStore();
  }
  // If `records` is a valid plain object, verify index integrity and auto-rebuild if missing/poisoned (P1-11)!
  if (
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw.version === 1 || raw.version === 2) &&
    raw.records &&
    typeof raw.records === 'object' &&
    !Array.isArray(raw.records)
  ) {
    if (!areIndexesConsistent(raw)) {
      return rebuildIndexes({ version: 2, records: raw.records, keyIndex: {}, titleIndex: {} });
    }
    return raw;
  }
  // Refuse to silently return an empty store that would overwrite corrupted user data!
  throw new CorruptedReadingStoreError('本地阅读记录结构损坏，已阻止自动覆盖，请先导出原始备份排查');
}

export async function loadRawReadingStore() {
  const res = await chrome.storage.local.get(READING_KEY);
  return res?.[READING_KEY] ?? null;
}

export async function saveReadingStore(store) {
  await chrome.storage.local.set({ [READING_KEY]: store });
}

export async function getStorageTelemetry() {
  const bytesUsed = await chrome.storage.local.getBytesInUse(null);
  const quotaBytes = chrome.storage.local.QUOTA_BYTES || 10 * 1024 * 1024;
  let corrupted = false;
  let records = [];
  try {
    const reading = await loadReadingStore();
    records = Object.values(reading.records);
  } catch (err) {
    if (err instanceof CorruptedReadingStoreError) {
      corrupted = true;
    } else {
      throw err;
    }
  }
  return {
    bytesUsed,
    quotaBytes,
    usagePercent: Number(((bytesUsed / quotaBytes) * 100).toFixed(2)),
    visitedCount: records.filter((r) => r.visited).length,
    readCount: records.filter((r) => r.read).length,
    totalRecords: records.length,
    corrupted,
  };
}
