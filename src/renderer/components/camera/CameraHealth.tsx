import { Button, ErrorState, Icon, StatusBadge, type ButtonSize } from '@renderer/components/ui';
import { describeActiveCamera, type ActiveCameraInfo, type CameraStatus } from '@renderer/lib/camera/health';
import type { CameraErrorInfo } from '@renderer/lib/camera/types';
import './camera.css';

/**
 * Shared camera-health UI (GAP3-02 / REN-06): status badge, "no signal" overlay,
 * the camera in use, and the big "Reconectar cámara" button. Used by Sesión,
 * Videos and Configuración so every screen tells the operator the same thing.
 */

interface StatusBadgeProps {
  status: CameraStatus;
  isMock?: boolean;
}

export function CameraStatusBadge({ status, isMock = false }: StatusBadgeProps) {
  switch (status) {
    case 'live':
      return (
        <StatusBadge tone="success" icon="camera">
          {isMock ? 'Simulada' : 'Cámara lista'}
        </StatusBadge>
      );
    case 'starting':
      return (
        <StatusBadge tone="active" pulse>
          Iniciando…
        </StatusBadge>
      );
    case 'reconnecting':
      return (
        <StatusBadge tone="warning" icon="retry" pulse>
          Reconectando cámara…
        </StatusBadge>
      );
    case 'disconnected':
      return <StatusBadge tone="danger">Cámara desconectada</StatusBadge>;
    case 'error':
      return <StatusBadge tone="danger">Cámara con error</StatusBadge>;
    default:
      return null;
  }
}

const OVERLAY_TEXT: Partial<Record<CameraStatus, string>> = {
  starting: 'Iniciando cámara…',
  reconnecting: 'Reconectando cámara…',
  disconnected: 'Cámara desconectada',
  error: 'Sin imagen de la cámara'
};

/** Over the preview while the camera is not live (the last frame stays dimmed below). */
export function CameraSignalOverlay({ status }: { status: CameraStatus }) {
  const text = OVERLAY_TEXT[status];
  if (!text) return null;
  const tone = status === 'starting' || status === 'reconnecting' ? 'busy' : 'down';
  return (
    <div className={`pb-camsignal pb-camsignal--${tone}`} role="status" aria-live="polite">
      <Icon name={tone === 'busy' ? 'retry' : 'warning'} size={34} className="pb-camsignal__icon" />
      <span>{text}</span>
    </div>
  );
}

interface DeviceInfoProps {
  device: ActiveCameraInfo | null;
  /** Label the operator chose (to name it when another camera replaced it). */
  preferredLabel?: string | null;
  /** False while the camera is lost: it is named as the last camera, not the one in use. */
  isLive?: boolean;
  /**
   * Offered next to the «No se encontró…» warning so the operator can go back to
   * the chosen camera in place (setup only; null = not offered).
   */
  onReconnect?: (() => void) | null;
}

/** "En uso: <nombre> · 1920×1080" plus a fallback / low-resolution warning. */
export function CameraDeviceInfo({ device, preferredLabel = null, isLive = true, onReconnect = null }: DeviceInfoProps) {
  if (!device) return null;
  const { text, warning } = describeActiveCamera(device, preferredLabel);
  return (
    <div className="pb-camdevice">
      <p className="pb-camdevice__name">
        <Icon name="camera" size={14} /> {isLive ? 'En uso' : 'Última cámara'}: {text}
      </p>
      {warning && (
        <p className="pb-camdevice__warn" role="alert">
          <Icon name="warning" size={14} /> {warning}
        </p>
      )}
      {isLive && device.isFallback && onReconnect && (
        <div className="pb-camdevice__action">
          <ReconnectCameraButton onClick={onReconnect} />
        </div>
      )}
    </div>
  );
}

interface ReconnectProps {
  onClick: () => void;
  size?: ButtonSize;
  disabled?: boolean;
}

export function ReconnectCameraButton({ onClick, size = 'md', disabled = false }: ReconnectProps) {
  return (
    <Button size={size} variant="primary" icon="retry" onClick={onClick} disabled={disabled}>
      Reconectar cámara
    </Button>
  );
}

interface ProblemProps {
  status: CameraStatus;
  error: CameraErrorInfo | null;
  onReconnect: () => void;
  /** Shown only outside event mode (opens Configuración). */
  onConfigure?: (() => void) | null;
}

/** Error panel with "Reconectar cámara" while the camera is not live. */
export function CameraProblem({ status, error, onReconnect, onConfigure = null }: ProblemProps) {
  if (status === 'live' || status === 'idle' || status === 'starting') return null;
  const fallback =
    status === 'reconnecting'
      ? { userMessage: 'Reconectando la cámara…', action: 'Espera unos segundos o pulsa «Reconectar cámara».' }
      : { userMessage: 'La cámara no está disponible.', action: 'Revisa la conexión y pulsa «Reconectar cámara».' };
  const info = error ?? fallback;
  return (
    <ErrorState
      compact
      userMessage={info.userMessage}
      action={info.action}
      retry={
        <div className="pb-camproblem__btns">
          <ReconnectCameraButton onClick={onReconnect} />
          {onConfigure && (
            <Button size="sm" variant="ghost" icon="settings" onClick={onConfigure}>
              Configurar cámara
            </Button>
          )}
        </div>
      }
    />
  );
}
