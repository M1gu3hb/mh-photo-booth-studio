import type { PosePackRecord, PoseRecord } from '@shared/types/entities';
import { queued, writeTx } from '../files/fileStore';
import type { WebDb } from './schema';

interface SeedPack {
  name: string;
  eventType: string | null;
  isDefault: boolean;
  poses: string[];
}

/**
 * Copy of SEED_PACKS in src/main/services/database/seed.ts (not exported there, and
 * that module is outside the browser import fence). parity.seed.spec.ts runs the
 * desktop seeder and fails if this copy drifts.
 */
export const SEED_PACKS: readonly SeedPack[] = [
  {
    name: 'General',
    eventType: null,
    isDefault: true,
    poses: ['Prepárense', 'Sonrían', 'Ahora una pose divertida', 'Todos juntos', 'Última foto']
  },
  {
    name: 'XV años',
    eventType: 'xv',
    isDefault: false,
    poses: [
      'La festejada al centro',
      'Todos sonrían',
      'Pose elegante',
      'Pose divertida',
      'Manos arriba',
      'Abrazo grupal'
    ]
  },
  {
    name: 'Boda',
    eventType: 'boda',
    isDefault: false,
    poses: [
      'Novios al centro',
      'Todos mirando a cámara',
      'Brindis imaginario',
      'Pose elegante',
      'Pose divertida',
      'Abrazo grupal'
    ]
  },
  {
    name: 'Bautizo',
    eventType: 'bautizo',
    isDefault: false,
    poses: ['Familia unida', 'Todos sonrían', 'Pose tierna', 'Miren a la cámara', 'Abrazo grupal']
  },
  {
    name: 'Graduación',
    eventType: 'graduacion',
    isDefault: false,
    poses: ['Levanten el diploma', 'Sonrisa de orgullo', 'Pose divertida', 'Todos juntos', 'Birrete arriba']
  },
  {
    name: 'Evento empresarial',
    eventType: 'empresa',
    isDefault: false,
    poses: ['Foto formal', 'Todos sonriendo', 'Pulgares arriba', 'Equipo completo', 'Pose divertida']
  },
  {
    name: 'Fiesta privada',
    eventType: 'fiesta',
    isDefault: false,
    poses: ['¡A divertirse!', 'Sonrían', 'Pose divertida', 'Todos juntos', 'Última foto']
  }
];

/** Idempotent, like the desktop seeder: seeds the default pose packs only when none exist. */
export async function seedPosePacks(db: WebDb): Promise<boolean> {
  const tx = writeTx(db, ['posePacks', 'poses']);
  const packs = tx.objectStore('posePacks');
  if ((await packs.count()) > 0) {
    await tx.done;
    return false;
  }
  const now = new Date().toISOString();
  const poses = tx.objectStore('poses');
  for (const seed of SEED_PACKS) {
    const pack: PosePackRecord = {
      id: crypto.randomUUID(),
      name: seed.name,
      eventType: seed.eventType,
      isDefault: seed.isDefault ? 1 : 0,
      createdAt: now,
      updatedAt: now
    };
    queued(packs.put(pack));
    seed.poses.forEach((text, index) => {
      const pose: PoseRecord = {
        id: crypto.randomUUID(),
        posePackId: pack.id,
        text,
        displayOrder: index,
        isActive: 1,
        createdAt: now,
        updatedAt: now
      };
      queued(poses.put(pose));
    });
  }
  await tx.done;
  return true;
}
