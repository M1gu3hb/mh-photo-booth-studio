import { useCallback, useEffect, useState } from 'react';
import { Card, Button, PrimaryButton, StatusBadge, Icon, useToast } from '@renderer/components/ui';
import type { RemoteConnectionInfo } from '@shared/types/remote';

/**
 * Phone-remote pairing panel (Fase B). Starts/stops the LAN control server and
 * shows the IP + PIN + pairing QR so the operator's phone (the MH Photo Booth
 * companion APK) can connect over the same WiFi — no internet needed.
 */
export function RemoteControlCard() {
  const { notify } = useToast();
  const [info, setInfo] = useState<RemoteConnectionInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const r = await window.photoBooth.remote.getInfo();
    if (r.ok) setInfo(r.data);
  }, []);

  useEffect(() => {
    void refresh();
    // Live updates when a phone connects/disconnects.
    return window.photoBooth.remote.onInfo(setInfo);
  }, [refresh]);

  const start = useCallback(async () => {
    setBusy(true);
    try {
      const r = await window.photoBooth.remote.start();
      if (r.ok) {
        setInfo(r.data);
        notify({ tone: 'success', title: 'Control remoto activado', message: `PIN ${r.data.pin}` });
      } else {
        notify({ tone: 'danger', title: 'No se pudo activar', message: r.error.userMessage });
      }
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const stop = useCallback(async () => {
    setBusy(true);
    try {
      await window.photoBooth.remote.stop();
      await refresh();
      notify({ tone: 'info', title: 'Control remoto desactivado' });
    } finally {
      setBusy(false);
    }
  }, [notify, refresh]);

  const running = Boolean(info?.running);

  return (
    <Card title="Control remoto (teléfono)" icon="qr">
      <p className="pb-settings__hint">
        Controla la cabina desde tu teléfono por la <strong>misma red WiFi</strong> (sin internet).
        Actívalo, y en la app <em>MH Photo Booth Control</em> escanea el código o escribe la IP y el PIN.
      </p>

      <div className="pb-remote__head">
        {running ? (
          <StatusBadge tone="success" icon="qr">
            Activo · {info?.clients ?? 0} teléfono(s)
          </StatusBadge>
        ) : (
          <StatusBadge tone="neutral">Apagado</StatusBadge>
        )}
        {running ? (
          <Button variant="danger" icon="stop" disabled={busy} onClick={() => void stop()}>
            Desactivar
          </Button>
        ) : (
          <PrimaryButton icon="qr" disabled={busy} onClick={() => void start()}>
            Activar control remoto
          </PrimaryButton>
        )}
      </div>

      {running && info && (
        <div className="pb-remote__body">
          {info.qrDataUrl && (
            <img className="pb-remote__qr" src={info.qrDataUrl} alt="QR para emparejar el teléfono" />
          )}
          <dl className="pb-remote__info">
            <div>
              <dt>PIN</dt>
              <dd className="pb-remote__pin">{info.pin}</dd>
            </div>
            <div>
              <dt>IP del equipo</dt>
              <dd>
                {info.addresses.length > 0
                  ? info.addresses.map((a) => <span key={a} className="pb-remote__ip">{a}</span>)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>Puerto</dt>
              <dd>{info.port}</dd>
            </div>
          </dl>
        </div>
      )}

      {running && info && (info.addresses.length === 0) && (
        <p className="pb-settings__hint">
          <Icon name="warning" size={14} /> No se detectó una red WiFi/LAN. Conecta el equipo a la
          misma red que el teléfono.
        </p>
      )}
    </Card>
  );
}
