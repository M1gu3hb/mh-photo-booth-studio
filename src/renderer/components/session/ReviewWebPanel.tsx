import { Button, StatusBadge, useToast } from '@renderer/components/ui';
import type { PublishState } from '@renderer/hooks/useSessionPublish';

interface ReviewWebPanelProps {
  publish: PublishState;
  /** Re-sends the session final (shown when the upload failed). */
  onRetry: () => void;
}

/**
 * Review card block for the web gallery (Fase 17): upload progress, a retry
 * when it failed, and the guest's QR + folio once published.
 */
export function ReviewWebPanel({ publish, onRetry }: ReviewWebPanelProps) {
  const { notify } = useToast();

  return (
    <div className="pb-review__web">
      {publish.status === 'uploading' && (
        <div className="pb-review__webrow">
          <StatusBadge tone="active" pulse>
            Subiendo a la página web…
          </StatusBadge>
          {publish.message && <span className="pb-review__webmsg">{publish.message}</span>}
        </div>
      )}
      {publish.status === 'failed' && (
        <div className="pb-review__webrow">
          <StatusBadge tone="warning">Subida pendiente</StatusBadge>
          <span className="pb-review__webmsg">{publish.message}</span>
          <Button size="sm" variant="secondary" icon="retry" onClick={onRetry}>
            Reintentar
          </Button>
        </div>
      )}
      {publish.status === 'done' && publish.qrDataUrl && (
        <div className="pb-review__webrow">
          <img className="pb-review__qr" src={publish.qrDataUrl} alt="QR para descargar" />
          <div className="pb-review__webinfo">
            <span className="pb-review__folio">Folio: {publish.folio}</span>
            <span className="pb-review__webmsg">Escanea el QR para ver y descargar la foto.</span>
            {publish.message && <span className="pb-review__webmsg">{publish.message}</span>}
            <div className="pb-review__webbtns">
              <Button
                size="sm"
                variant="secondary"
                icon="duplicate"
                onClick={() => {
                  void navigator.clipboard.writeText(publish.folio ?? '');
                  notify({ tone: 'success', title: 'Folio copiado', message: publish.folio ?? '' });
                }}
              >
                Copiar folio
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="export"
                onClick={() => publish.pageUrl && void window.photoBooth.web.openPage(publish.pageUrl)}
              >
                Abrir página
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
