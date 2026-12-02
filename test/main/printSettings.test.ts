import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openNodeSqlite } from '../helpers/nodeSqlite';
import { runMigrations } from '../../src/main/services/database/migrate';
import { createRepositories, type Repositories } from '../../src/main/services/database/repositories';
import { SettingsService } from '../../src/main/services/settings/SettingsService';
import { DEFAULT_PRINT_SETTINGS } from '../../src/shared/constants/print';
import { SETTING_KEYS } from '../../src/shared/constants/settings';
import type { Db } from '../../src/main/services/database/types';

describe('SettingsService print settings', () => {
  let db: Db;
  let repos: Repositories;
  let settings: SettingsService;

  beforeEach(() => {
    db = openNodeSqlite();
    runMigrations(db);
    repos = createRepositories(db);
    settings = new SettingsService(repos.settings);
    settings.ensureDefaults();
  });

  afterEach(() => db.close());

  it('defaults to the safe image export before anything is configured', () => {
    expect(settings.getPrintSettings()).toEqual(DEFAULT_PRINT_SETTINGS);
  });

  it('persists every field in the key/value settings table (no migration)', () => {
    const saved = settings.setPrintSettings({
      printerName: 'EPSON L8050 Series',
      method: 'windows',
      layoutMode: '2-up',
      paperSource: 'sheet'
    });
    expect(saved).toEqual({
      printerName: 'EPSON L8050 Series',
      method: 'windows',
      layoutMode: '2-up',
      paperSource: 'sheet'
    });
    // A fresh service over the same DB reads the same values back.
    expect(new SettingsService(repos.settings).getPrintSettings()).toEqual(saved);
    expect(repos.settings.get(SETTING_KEYS.printPrinterName)).toBe('EPSON L8050 Series');
  });

  it('applies partial patches without touching other fields', () => {
    settings.setPrintSettings({ printerName: 'Canon SELPHY', method: 'windows' });
    const after = settings.setPrintSettings({ layoutMode: '1-up' });
    expect(after.printerName).toBe('Canon SELPHY');
    expect(after.method).toBe('windows');
    expect(after.layoutMode).toBe('1-up');
  });

  it('clears the printer with null', () => {
    settings.setPrintSettings({ printerName: 'Canon SELPHY' });
    expect(settings.setPrintSettings({ printerName: null }).printerName).toBeNull();
  });

  it('repairs corrupt stored values to the defaults', () => {
    repos.settings.set(SETTING_KEYS.printMethod, 'fax');
    repos.settings.set(SETTING_KEYS.printLayoutMode, '7-up');
    repos.settings.set(SETTING_KEYS.printPaperSource, 'roll');
    const read = settings.getPrintSettings();
    expect(read.method).toBe('image');
    expect(read.layoutMode).toBe('auto');
    expect(read.paperSource).toBe('driver');
  });
});
