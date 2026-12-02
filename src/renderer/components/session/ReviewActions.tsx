import { Button, PrimaryButton, DangerButton } from '@renderer/components/ui';
import { clampCopies } from '@shared/lib/printPlan';

interface ReviewActionsProps {
  /** Configured direct printer, or null when Imprimir only saves an image. */
  directPrinter: string | null;
  copies: number;
  printing: boolean;
  canPrint: boolean;
  onPrint: () => void;
  onRepeat: () => void;
  /** Null hides "Más opciones" (event mode has no /impresion). */
  onMoreOptions: (() => void) | null;
  finalizeLabel: string;
  onFinalize: () => void;
}

/**
 * Review footer of the session: honest print note + Repetir / Imprimir /
 * Más opciones / Finalizar. The print button says what will really happen
 * (send to the printer vs. only save the sheet as an image).
 */
export function ReviewActions({
  directPrinter,
  copies,
  printing,
  canPrint,
  onPrint,
  onRepeat,
  onMoreOptions,
  finalizeLabel,
  onFinalize
}: ReviewActionsProps) {
  // Event "Copias" = 4×6 sheets per print (a 2×6 strip sheet already carries 2
  // strips); show the clamped number that really goes to the printer.
  const sheets = clampCopies(copies);
  const printLabel = printing
    ? 'Imprimiendo…'
    : directPrinter
      ? `Imprimir (${sheets === 1 ? '1 hoja' : `${sheets} hojas`})`
      : 'Guardar hoja (sin impresora)';

  return (
    <>
      <p className="pb-review__note">
        La imagen final y los originales se guardaron en la carpeta del evento.{' '}
        {directPrinter
          ? `Imprimir la manda a ${directPrinter}.`
          : 'Sin impresora configurada: Imprimir solo guarda la hoja como imagen (Configuración → Impresora).'}
      </p>
      <div className="pb-review__actions">
        <DangerButton icon="retry" onClick={onRepeat}>
          Repetir sesión
        </DangerButton>
        <Button variant="secondary" icon="print" disabled={!canPrint || printing} onClick={onPrint}>
          {printLabel}
        </Button>
        {onMoreOptions && (
          <Button variant="ghost" icon="print" onClick={onMoreOptions}>
            Más opciones
          </Button>
        )}
        <PrimaryButton icon="check" onClick={onFinalize}>
          {finalizeLabel}
        </PrimaryButton>
      </div>
    </>
  );
}
