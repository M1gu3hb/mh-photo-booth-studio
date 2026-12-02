/**
 * Windows PRINTER_INFO_2.Status bits (winspool.h) that mean "this printer will
 * not put the photo on paper right now". Busy / printing / warming up / power
 * save / low ink are normal states and are NOT listed.
 *
 * Best effort only: Windows often keeps reporting a USB printer as ready while
 * it is switched off or unplugged (the job just waits in the queue), so an
 * empty result does NOT prove the printer is on. Never block a print on this —
 * it only turns the success toast and Diagnóstico into a warning.
 */
const PROBLEM_BITS: readonly (readonly [number, string])[] = [
  [0x00000080, 'fuera de línea'],
  [0x00001000, 'no disponible'],
  [0x00000001, 'en pausa'],
  [0x00000002, 'con error'],
  [0x00000010, 'sin papel'],
  [0x00000008, 'con papel atascado'],
  [0x00000040, 'con un problema de papel'],
  [0x00040000, 'sin tinta'],
  [0x00400000, 'con la tapa abierta'],
  [0x00000800, 'con la bandeja de salida llena'],
  [0x00100000, 'esperando que alguien la atienda'],
  [0x00200000, 'sin memoria']
];

/** Spanish labels for the problem bits set in `status` (empty when none / unknown). */
export function printerStatusProblems(status: number | null | undefined): string[] {
  if (typeof status !== 'number' || !Number.isInteger(status) || status <= 0) return [];
  return PROBLEM_BITS.filter(([bit]) => (status & bit) !== 0).map(([, label]) => label);
}

/** Operator-facing warning for a printer Windows reports as not ready, else null. */
export function printerStatusWarning(name: string, status: number | null | undefined): string | null {
  const problems = printerStatusProblems(status);
  if (problems.length === 0) return null;
  return `Windows reporta "${name}" ${problems.join(', ')}. Revisa la impresora y su cola de impresión.`;
}
