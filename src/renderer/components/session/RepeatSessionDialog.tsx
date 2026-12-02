import { Button, DangerButton, Icon, Modal } from '@renderer/components/ui';
import type { LivePrintStatus, LivePublishStatus } from '@shared/types/live';

interface RepeatSessionDialogProps {
  open: boolean;
  busy: boolean;
  /** Print state of the session on screen (warns when it already went out). */
  printStatus: LivePrintStatus;
  /** Web publish state + folio of the session on screen. */
  publishStatus: LivePublishStatus;
  folio: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

function printWarning(status: LivePrintStatus): string | null {
  if (status === 'sent' || status === 'printing') {
    return 'Esta sesión YA SE MANDÓ A IMPRIMIR. El invitado conserva su impresión, pero aquí ya no podrás reimprimirla desde el Historial.';
  }
  if (status === 'saved') return 'La hoja de esta sesión ya se guardó como imagen; también se perderá del Historial.';
  return null;
}

function publishWarning(status: LivePublishStatus, folio: string | null): string | null {
  if (status === 'done') {
    return `Esta foto YA SE PUBLICÓ en la página${folio ? ` (folio ${folio})` : ''}. Seguirá visible ahí aunque repitas la sesión.`;
  }
  if (status === 'uploading') {
    return 'La foto se está subiendo a la página: puede quedar publicada aunque repitas la sesión.';
  }
  return null;
}

/**
 * Confirmation before "Repetir sesión" (REN-04): it permanently deletes the
 * guest's originals and the session row, so it never runs on one click and it
 * says plainly when the session was already printed or published.
 */
export function RepeatSessionDialog({
  open,
  busy,
  printStatus,
  publishStatus,
  folio,
  onCancel,
  onConfirm
}: RepeatSessionDialogProps) {
  const warnings = [printWarning(printStatus), publishWarning(publishStatus, folio)].filter(
    (w): w is string => Boolean(w)
  );

  return (
    <Modal
      open={open}
      onClose={busy ? () => undefined : onCancel}
      title="¿Repetir toda la sesión?"
      size="md"
      closeOnBackdrop={false}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={onCancel} disabled={busy}>
            No, conservarla
          </Button>
          <DangerButton size="lg" icon="delete" onClick={onConfirm} disabled={busy}>
            {busy ? 'Borrando…' : 'Sí, borrar y repetir'}
          </DangerButton>
        </>
      }
    >
      <div className="pb-repeat">
        <p>
          Se <strong>borrarán para siempre</strong> las fotos originales de este invitado y la sesión
          desaparecerá del Historial. Después podrás tomar una sesión nueva.
        </p>
        {warnings.map((text) => (
          <p key={text} className="pb-repeat__warn" role="alert">
            <Icon name="warning" size={18} /> <span>{text}</span>
          </p>
        ))}
        <p className="pb-repeat__tip">
          <Icon name="info" size={16} />{' '}
          <span>
            Si solo una foto salió mal, usa <strong>Repetir</strong> debajo de esa foto: la sesión se
            conserva y la foto nueva se sube con el mismo folio (la página puede tardar unos minutos
            en mostrarla).
          </span>
        </p>
      </div>
    </Modal>
  );
}
