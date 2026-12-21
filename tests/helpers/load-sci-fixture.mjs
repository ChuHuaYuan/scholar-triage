/**
 * Test helper: loads local personal `data/sci-journals.json` when present (for full 22k-journal
 * local verification), OR falls back to a tiny 100% synthetic fixture when cloned from the
 * public GitHub repository where `data/sci-journals.json` is intentionally gitignored.
 *
 * Set `FORCE_SYNTHETIC_SCI=1` to verify the public-clone fallback path even when local data exists.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SYNTHETIC_SCI_FIXTURE = {
  meta: {
    source: 'Synthetic public test fixture (not real commercial JCR/CAS dataset)',
    casEdition: '2025',
    jcrEdition: '2024',
    localPersonalUseOnly: true,
    synthetic: true,
    journalCount: 14,
  },
  journals: [
    { n: 'IEEE Communications Surveys and Tutorials', i: ['1553-877X'], c: 1, t: 1, cat: 'CS', w: 'SCIE', q: 'Q1', f: 46.7 },
    { n: 'Journal of Applied Remote Sensing', i: ['1931-3195'], c: 4, cat: 'Earth', w: 'SCIE', q: 'Q3', f: 1.4 },
    { n: 'IEEE MICRO', i: ['0272-1732', '1937-4143'], c: 3, cat: 'CS', w: 'SCIE', q: 'Q2', f: 2.9 },
    { n: 'AI', i: ['2673-2688'], c: 4, cat: 'CS', w: 'ESCI', q: 'Q2', f: 3.1 },
    { n: 'HEALTH', i: ['1363-4593'], c: 3, cat: 'Med', w: 'SSCI', q: 'Q2', f: 2.0 },
    { n: 'SPIN', i: ['2010-3247'], c: 4, cat: 'Phys', w: 'SCIE', q: 'Q4', f: 0.9 },
    { n: 'IoT', i: ['2624-831X'], c: 4, cat: 'CS', w: 'ESCI', q: 'Q2', f: 3.0 },
    { n: 'Journal of Computer Science & Technology', i: ['1666-6046', '1666-6038'], c: 4, cat: 'CS', w: 'ESCI', q: 'Q4', f: 0.7 },
    { n: 'JOURNAL OF COMPUTER SCIENCE AND TECHNOLOGY', i: ['1000-9000', '1860-4749'], c: 4, cat: 'CS', w: 'SCIE', q: 'Q3', f: 1.3 },
    { n: 'NATURE', i: ['0028-0836', '1476-4687'], c: 1, t: 1, cat: 'Multi', w: 'SCIE', q: 'Q1', f: 48.5 },
    { n: 'SCIENCE', i: ['0036-8075', '1095-9203'], c: 1, t: 1, cat: 'Multi', w: 'SCIE', q: 'Q1', f: 45.8 },
    { n: 'WIRELESS PERSONAL COMMUNICATIONS', i: ['0929-6212', '1572-834X'], c: 4, cat: 'CS', w: 'SCIE', q: 'Q3', f: 1.9 },
    { n: 'SYNTHETIC LOW IF JOURNAL', i: ['0000-0019'], c: 4, cat: 'Test', w: 'ESCI', q: 'Q4', f: 0.1, fl: 1 },
    { n: 'HISTORY WORKSHOP JOURNAL', i: ['1363-3554'], c: 2, cat: 'Hist', w: 'AHCI', q: 'Q1', f: 0.8 },
  ],
};

export function loadSciDataOrFixture(rootDir) {
  const filePath = path.join(rootDir, 'data/sci-journals.json');
  if (process.env.FORCE_SYNTHETIC_SCI !== '1' && fs.existsSync(filePath)) {
    return {
      data: JSON.parse(fs.readFileSync(filePath, 'utf-8')),
      isFullLocal: true,
    };
  }
  return {
    data: SYNTHETIC_SCI_FIXTURE,
    isFullLocal: false,
  };
}
