import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PosePackRecord, PoseRecord } from '@shared/types/entities';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories } from '../../main/services/database/repositories';
import { seedPosePacks as seedDesktop } from '../../main/services/database/seed';
import type { Db } from '../../main/services/database/types';
import { SEED_PACKS, seedPosePacks } from '../db/seed';
import { openWebDb, type WebDb } from '../db/schema';

interface PackView {
  name: string;
  eventType: string | null;
  isDefault: number;
  poses: Array<{ text: string; displayOrder: number; isActive: number }>;
}

/** Id/timestamp-free view of seeded packs, in creation order (packs by name order of SEED_PACKS). */
function view(packs: PosePackRecord[], poses: PoseRecord[], order: string[]): PackView[] {
  return [...packs]
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
    .map((pack) => ({
      name: pack.name,
      eventType: pack.eventType,
      isDefault: pack.isDefault,
      poses: poses
        .filter((pose) => pose.posePackId === pack.id)
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .map(({ text, displayOrder, isActive }) => ({ text, displayOrder, isActive }))
    }));
}

describe('parity: pose-pack seed', () => {
  let sqlite: Db;
  let web: WebDb;

  beforeEach(async () => {
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    web = await openWebDb(`seed-${randomUUID()}`);
  });

  afterEach(() => {
    sqlite.close();
    web.close();
  });

  it('the web seed equals the main seed (packs, defaults, poses and order)', async () => {
    const repos = createRepositories(sqlite);
    expect(seedDesktop(sqlite, repos)).toBe(true);
    const desktopPacks = repos.posePacks.list();
    const desktopPoses = repos.poses.list();

    expect(await seedPosePacks(web)).toBe(true);
    const webPacks = await web.getAll('posePacks');
    const webPoses = await web.getAll('poses');

    const order = SEED_PACKS.map((pack) => pack.name);
    expect(webPacks).toHaveLength(desktopPacks.length);
    expect(webPoses).toHaveLength(desktopPoses.length);
    expect(view(webPacks, webPoses, order)).toEqual(view(desktopPacks, desktopPoses, order));
  });

  it('seeds records with the desktop shapes', async () => {
    await seedPosePacks(web);
    const [pack] = await web.getAll('posePacks');
    const [pose] = await web.getAll('poses');
    expect(Object.keys(pack).sort()).toEqual(['createdAt', 'eventType', 'id', 'isDefault', 'name', 'updatedAt']);
    expect(Object.keys(pose).sort()).toEqual(
      ['createdAt', 'displayOrder', 'id', 'isActive', 'posePackId', 'text', 'updatedAt'].sort()
    );
  });

  it('is idempotent: a second run seeds nothing', async () => {
    expect(await seedPosePacks(web)).toBe(true);
    const before = await web.count('poses');
    expect(await seedPosePacks(web)).toBe(false);
    expect(await web.count('poses')).toBe(before);
    expect(await web.count('posePacks')).toBe(SEED_PACKS.length);
  });
});
