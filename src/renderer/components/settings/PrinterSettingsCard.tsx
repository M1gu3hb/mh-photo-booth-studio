import { useCallback, useEffect, useState } from 'react';
import { Card, Button, PrimaryButton, Select, StatusBadge, Icon, useToast } from '@renderer/components/ui';
import {
  DIRECT_PRINT_METHOD_OPTIONS,
  PAPER_SOURCE_OPTIONS,
  PRINT_LAYOUT_OPTIONS
} from '@shared/constants/print';
import { classifyPrinter, printerWarning } from '@shared/lib/printerKind';
import type {
  DirectPrintMethod,
  PaperSource,
  PrinterInfo,
  PrintLayoutSetting,
  PrintSettings
} from '@shared/types/print';
import { buildTestSheet } from '@renderer/lib/print/testSheet';
import { describeTestResult, TEST_SHEET_CHECK } from '@renderer/lib/print/printOutcome';
import './settings-extra.css';

function printerLabel(p: PrinterInfo): string {
  const tags = [
    classifyPrinter(p.name) === 'photo' ? null : 'no apta para fotos',
    p.isDefault ? 'predeterminada' : null
  ].filter(Boolean);
  return tags.length > 0 ? `${p.displayName} (${tags.join(', ')})` : p.displayName;
}

/**
 * Configuración → Impresora. Persists printer / method / 4×6 layout / paper
 * source used by Sesión "Imprimir", the live 'print' command (auto mode,
 * public view, phone) and History "Reimprimir", and prints a 4×6 test sheet
 * through the very same adapter.
 */
export function PrinterSettingsCard() {
  const { notify } = useToast();
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [settings, setSettings] = useState<PrintSettings | null>(null);
  const [testing, setTesting] = useState(false);

  const refreshPrinters = useCallback(async () => {
    const r = await window.photoBooth.print.listPrinters();
    if (r.ok) setPrinters(r.data);
  }, []);

  useEffect(() => {
    let active = true;
    void window.photoBooth.print.getSettings().then((r) => {
      if (active && r.ok) setSettings(r.data);
    });
    void refreshPrinters();
    return () => {
      active = false;
    };
  }, [refreshPrinters]);

  async function save(patch: Partial<PrintSettings>, title: string) {
    const r = await window.photoBooth.print.setSettings(patch);
    if (r.ok) {
      setSettings(r.data);
      notify({ tone: 'success', title });
    } else {
      notify({ tone: 'danger', title: 'No se pudo guardar', message: r.error.userMessage });
    }
  }

  function choosePrinter(name: string) {
    // Picking a photo printer implies "print directly"; a virtual/thermal one
    // (e.g. the POS-58 receipt printer) turns direct printing OFF so guest photos
    // can never go there (resolvePrintPlan refuses it too).
    const isPhoto = name !== '' && classifyPrinter(name) === 'photo';
    const method: DirectPrintMethod | null =
      isPhoto && settings?.method === 'image' ? 'windows' : !isPhoto && name !== '' ? 'image' : null;
    const title = !name
      ? 'Sin impresora: se guardará la hoja como imagen'
      : method === 'image'
        ? `${name} no sirve para fotos: solo se guardará la imagen`
        : `Impresora: ${name}`;
    void save({ printerName: name || null, ...(method ? { method } : {}) }, title);
  }

  async function printTestSheet() {
    if (!settings) return;
    const name = settings.method === 'windows' ? settings.printerName : null;
    const warning = name ? printerWarning(name) : null;
    if (warning) {
      notify({ tone: 'danger', title: 'Hoja de prueba cancelada', message: `${warning} Elige la impresora fotográfica.` });
      return;
    }
    setTesting(true);
    try {
      const sheet = await buildTestSheet(name);
      const r = await window.photoBooth.print.printTest({
        sheetBytes: sheet.png,
        sheetWidth: sheet.width,
        sheetHeight: sheet.height
      });
      if (r.ok) notify(describeTestResult(r.data));
      else notify({ tone: 'danger', title: 'La hoja de prueba falló', message: `${r.error.userMessage} ${r.error.action}` });
    } catch {
      notify({ tone: 'danger', title: 'No se pudo preparar la hoja de prueba', message: 'Vuelve a intentarlo.' });
    } finally {
      setTesting(false);
    }
  }

  if (!settings) {
    return (
      <Card title="Impresora" icon="print">
        <p className="pb-settings__hint">Cargando impresoras…</p>
      </Card>
    );
  }

  const selected = settings.printerName ?? '';
  const installed = printers.some((p) => p.name === selected);
  const options = [
    { value: '', label: 'Ninguna (solo guardar imagen)' },
    ...(selected && !installed ? [{ value: selected, label: `${selected} (no conectada)` }] : []),
    ...printers.map((p) => ({ value: p.name, label: printerLabel(p) }))
  ];
  const warning = selected ? printerWarning(selected) : null;
  const direct = settings.method === 'windows' && selected !== '';

  return (
    <Card title="Impresora" icon="print">
      <p className="pb-settings__hint">
        Se usa en Sesión (Imprimir), el modo automático, la vista al público, el teléfono y
        Reimprimir del Historial.
      </p>
      <div className="pb-printset">
        <div className="pb-printset__controls">
          <Select
            label="Impresora fotográfica"
            value={selected}
            onChange={(e) => choosePrinter(e.target.value)}
            options={options}
          />
          {warning && (
            <p className="pb-printset__warn">
              <Icon name="warning" size={16} /> {warning}
            </p>
          )}
          {selected && !installed && (
            <p className="pb-printset__warn">
              <Icon name="warning" size={16} /> No se encuentra "{selected}". Enciéndela, conéctala y
              pulsa Buscar impresoras.
            </p>
          )}
          <Select
            label="Al pulsar Imprimir"
            value={settings.method}
            onChange={(e) => void save({ method: e.target.value as DirectPrintMethod }, 'Método de impresión guardado')}
            options={DIRECT_PRINT_METHOD_OPTIONS.map((o) => ({ value: o.key, label: o.label }))}
          />
          <Select
            label="Acomodo en la hoja 4×6"
            value={settings.layoutMode}
            onChange={(e) => void save({ layoutMode: e.target.value as PrintLayoutSetting }, 'Acomodo guardado')}
            options={PRINT_LAYOUT_OPTIONS.map((o) => ({ value: o.key, label: o.label }))}
          />
          <Select
            label="Papel 4×6"
            hint="Recomendado: fija 4×6 sin bordes en las Preferencias de la impresora."
            value={settings.paperSource}
            onChange={(e) => void save({ paperSource: e.target.value as PaperSource }, 'Papel guardado')}
            options={PAPER_SOURCE_OPTIONS.map((o) => ({ value: o.key, label: o.label }))}
          />
          <div className="pb-printset__btns">
            <Button variant="secondary" icon="retry" onClick={() => void refreshPrinters()}>
              Buscar impresoras
            </Button>
            <PrimaryButton icon="print" disabled={testing} onClick={() => void printTestSheet()}>
              {testing ? 'Enviando…' : 'Imprimir hoja de prueba'}
            </PrimaryButton>
          </div>
        </div>
        <div className="pb-printset__status">
          {direct && !warning && installed ? (
            <StatusBadge tone="success" icon="print">
              Imprime directo en {selected}
            </StatusBadge>
          ) : direct ? (
            <StatusBadge tone="danger">
              {warning ? 'No imprimirá: elige una impresora fotográfica' : 'Revisa la impresora elegida'}
            </StatusBadge>
          ) : (
            <StatusBadge tone="warning">Solo guarda la hoja como imagen (no imprime)</StatusBadge>
          )}
          <p className="pb-settings__hint">
            Antes del evento, en Windows → Impresoras → tu impresora → Preferencias de impresión:
            papel 4×6 (10×15 cm) <strong>sin bordes</strong>, papel fotográfico y calidad Foto.
            Luego imprime la hoja de prueba: {TEST_SHEET_CHECK}
          </p>
        </div>
      </div>
    </Card>
  );
}
