import { useEffect } from 'react';
import { useToast } from '@renderer/components/ui';

const ALERT_TOAST_MS = 12_000;

/**
 * Security warning of the phone remote (many wrong PINs from the LAN), shown
 * on whatever operator screen is open — not only in Configuración. Main sends
 * it to the operator window only, at most once per 10 minutes.
 */
export function useRemoteAlerts(): void {
  const { notify } = useToast();
  useEffect(
    () =>
      window.photoBooth.remote.onAlert((alert) =>
        notify({
          tone: 'danger',
          title: `Control remoto: ${alert.failedAttempts10min} PIN incorrectos en 10 min`,
          message: `${alert.message} Si no reconoces los intentos, desactiva el control remoto en Configuración.`,
          durationMs: ALERT_TOAST_MS
        })
      ),
    [notify]
  );
}
