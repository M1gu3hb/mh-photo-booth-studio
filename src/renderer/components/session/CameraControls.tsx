import { Button, Icon } from '@renderer/components/ui';

interface CameraControlsProps {
  rotation: number;
  mirror: boolean;
  zoom: number;
  disabled?: boolean;
  onRotate: () => void;
  onToggleMirror: () => void;
  onZoom: (value: number) => void;
}

/** Rotate / mirror / zoom controls of the photo camera (Fase 21-22, Fase A). */
export function CameraControls({
  rotation,
  mirror,
  zoom,
  disabled = false,
  onRotate,
  onToggleMirror,
  onZoom
}: CameraControlsProps) {
  return (
    <>
      <Button size="sm" variant="secondary" icon="retry" disabled={disabled} onClick={onRotate}>
        Girar cámara ({rotation}°)
      </Button>
      <Button
        size="sm"
        variant={mirror ? 'primary' : 'secondary'}
        icon="camera"
        disabled={disabled}
        onClick={onToggleMirror}
      >
        Espejo: {mirror ? 'sí' : 'no'}
      </Button>
      <label className="pb-zoomctl">
        <Icon name="camera" size={14} /> Zoom
        <input
          type="range"
          min={1}
          max={3}
          step={0.1}
          value={zoom}
          disabled={disabled}
          onChange={(e) => onZoom(Number(e.target.value))}
        />
        <span>{zoom.toFixed(1)}×</span>
      </label>
    </>
  );
}
