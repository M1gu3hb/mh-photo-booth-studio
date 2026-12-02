import { useCallback, useEffect, useState } from 'react';
import { Card, Button, PrimaryButton, DangerButton, StatusBadge, Icon, useToast } from '@renderer/components/ui';
import type { RemoteConnectionInfo } from '@shared/types/remote';
import {
  fallbackPort,
  phonesLabel,
  pickEndpoint,
  remoteStartError,
  remoteWarnings,
  type RemoteStartErrorView
} from '@renderer/lib/remote/remoteCard';

/**
 * Phone remote (DEC-022). Starts/stops the LAN server and shows how to pair:
 * the phone's camera scans the QR (http://IP:puerto/#pin=…) and the browser
 * opens a page served by this PC — nothing to install, no internet needed.
 * A new PIN on every activation; the card also shows connected phones, wrong
 * PIN attempts / lockouts and a failed activation (e.g. port busy).
 */
export function RemoteControlCard() {
  const { notify } = useToast();
  const [info, setInfo] = useState<RemoteConnectionInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<RemoteStartErrorView | null>(null);
  const [chosenIp, setChosenIp] = useState<string | null>(null);
  // How many times «Probar otro puerto» was pressed (picks the next fallback port).
  const [portAttempt, setPortAttempt] = useState(0);

  const refresh = useCallback(async () => {
    const r = await window.photoBooth.remote.getInfo();
    if (r.ok) setInfo(r.data);
  }, []);

  useEffect(() => {
    void refresh();
    // Live updates: phones connecting/disconnecting, wrong PINs, lockouts.
    return window.photoBooth.remote.onInfo(setInfo);
  }, [refresh]);

  /** Activar on the default port, or on `port` («Probar otro puerto»). */
  const start = useCallback(async (port?: number) => {
    setBusy(true);
    setStartError(null);
    try {
      const r = await window.photoBooth.remote.start(port);
      if (r.ok) {
        setInfo(r.data);
        notify({ tone: 'success', title: 'Control remoto activado', message: 'Escanea el QR con la cámara del teléfono.' });
      } else {
        setStartError(remoteStartError(r.error));
        notify({ tone: 'danger', title: 'No se pudo activar', message: r.error.userMessage });
      }
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const tryOtherPort = useCallback(() => {
    const port = fallbackPort(portAttempt);
    setPortAttempt((n) => n + 1);
    void start(port);
  }, [portAttempt, start]);

  const stop = useCallback(async () => {
    setBusy(true);
    try {
      const r = await window.photoBooth.remote.stop();
      await refresh();
      if (r.ok) notify({ tone: 'info', title: 'Control remoto desactivado', message: 'Los teléfonos ya no controlan la cabina.' });
      else notify({ tone: 'danger', title: 'No se pudo desactivar', message: r.error.userMessage });
    } finally {
      setBusy(false);
    }
  }, [notify, refresh]);

  const running = Boolean(info?.running);
  const endpoint = info ? pickEndpoint(info.endpoints, chosenIp) : null;
  const warnings = info ? remoteWarnings(info) : [];

  return (
    <Card title="Control remoto (teléfono)" icon="qr">
      <p className="pb-settings__hint">
        Maneja la cabina desde tu teléfono: <strong>tomar fotos, imprimir, siguiente invitado y grabar videos</strong>,
        en modo manual o automático. No se instala nada: el teléfono abre una página que da esta PC por la red
        local, sin internet.
      </p>

      <div className="pb-remote__head">
        {running ? (
          <StatusBadge tone="success" icon="qr">
            Activo · {phonesLabel(info?.clients ?? 0)}
          </StatusBadge>
        ) : (
          <StatusBadge tone="neutral">Apagado</StatusBadge>
        )}
        {running ? (
          <DangerButton size="lg" icon="stop" disabled={busy} onClick={() => void stop()}>
            Desactivar
          </DangerButton>
        ) : (
          <PrimaryButton size="lg" icon="qr" disabled={busy} onClick={() => void start()}>
            Activar control remoto
          </PrimaryButton>
        )}
      </div>

      {!running && startError && (
        <div className="pb-remote__error" role="alert">
          <Icon name="warning" size={18} />
          <div>
            <strong>{startError.title}</strong>
            <p>{startError.action}</p>
            {startError.canTryOtherPort && (
              <div className="pb-remote__erract">
                <Button size="lg" variant="secondary" icon="retry" disabled={busy} onClick={tryOtherPort}>
                  Probar otro puerto
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {running && info && endpoint && (
        <div className="pb-remote__body">
          <figure className="pb-remote__qrwrap">
            {endpoint.qrDataUrl && (
              <img className="pb-remote__qr" src={endpoint.qrDataUrl} alt="QR para abrir el control en el teléfono" />
            )}
            <figcaption>Escanéalo con la cámara del teléfono</figcaption>
          </figure>
          <dl className="pb-remote__info">
            <div>
              <dt>PIN</dt>
              <dd className="pb-remote__pin">{info.pin}</dd>
            </div>
            <div>
              <dt>O escribe en el navegador del teléfono</dt>
              <dd className="pb-remote__url">{endpoint.pageUrl}</dd>
            </div>
            {info.endpoints.length > 1 && (
              <div>
                <dt>Red de la PC (elige la del teléfono)</dt>
                <dd className="pb-remote__nets">
                  {info.endpoints.map((e) => (
                    <Button
                      key={e.ip}
                      size="sm"
                      variant={e.ip === endpoint.ip ? 'primary' : 'secondary'}
                      onClick={() => setChosenIp(e.ip)}
                    >
                      {e.iface} · {e.ip}
                    </Button>
                  ))}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {warnings.map((w) => (
        <p key={w.text} className={`pb-remote__warn pb-remote__warn--${w.tone}`} role="status">
          <Icon name="warning" size={16} /> {w.text}
        </p>
      ))}

      <ol className="pb-remote__guide">
        <li>
          Conecta el teléfono a la <strong>misma red Wi-Fi que esta PC</strong> (tu router o el hotspot de tu
          teléfono). <strong>Nunca a la Wi-Fi de invitados del salón.</strong>
        </li>
        <li>Activa y escanea el QR con la cámara del teléfono: se abre la página ya con el PIN.</li>
        <li>
          Deja abierta en la PC <strong>Sesión de fotos</strong>, <strong>Modo evento</strong>, Videos o Modo
          doble: el teléfono manda a la pantalla abierta.
        </li>
        <li>
          Si no abre: revisa que la red no aísle equipos y que el Firewall de Windows permita la app. Sube el
          bloqueo de pantalla del teléfono a 10 min.
        </li>
      </ol>
      <p className="pb-settings__hint">
        <Icon name="info" size={14} /> El PIN cambia cada vez que lo activas. Desactívalo al terminar el evento.
      </p>
    </Card>
  );
}
