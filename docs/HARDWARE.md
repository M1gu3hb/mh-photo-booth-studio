# HARDWARE.md — Hardware y Compatibilidad

## Estado (2026-12-02)

| Pieza | Estado |
|---|---|
| Computadora | Laptop Windows 10, plan de energía en "Nunca" (verificado con `powercfg`). |
| Impresora del evento | **Inyección de tinta fotográfica (Epson/Canon/HP) con papel 4×6** — modelo exacto por confirmar, **todavía no conectada**. |
| Impresoras instaladas hoy | Solo **POS-58** (térmica de recibos, predeterminada de Windows) y **OneNote (Desktop)**. La app las marca "no apta para fotos" y **nunca les manda fotos**. No usarlas en pruebas. |
| Cámara | Webcam USB o iVCam (teléfono como cámara, mejor por USB). DSLR sin confirmar. |
| Red | Por confirmar en el salón: se recomienda **router de viaje propio** o hotspot del teléfono. |
| 2º monitor | Para la vista al público; conectar y "Extender" (Win+P) antes de abrir la app. |

---

## Impresora de inyección de tinta — configuración 4×6 sin bordes

La app imprime **silenciosamente** a la impresora elegida en Configuración → Impresora (DEC-023). El
tamaño de papel lo pone **el driver** (opción recomendada "El de Windows"); "Forzar 4×6 desde la app"
es el plan B.

1. Instalar el **driver oficial** del modelo (no el genérico de Windows) y conectar por USB.
2. **Windows → Configuración → Impresoras y escáneres → (impresora) → Preferencias de impresión:**
   - Tamaño: **4×6 in / 10×15 cm**, **Sin bordes** (borderless).
   - Tipo de papel: **fotográfico** (brillante/satinado según el papel real).
   - Calidad: **Foto / Alta**.
   - Si el driver tiene "Expansión" o "Ampliación" para sin bordes, dejarla en el mínimo que no deje
     borde blanco.
   - Recomendado: **establecerla como predeterminada** (protege el plan B de Ctrl+P).
3. En la app: Configuración → Impresora → elegirla, "Acomodo" Automático, "Papel 4×6" = El de Windows.
4. **Hoja de prueba** (Configuración → Impresora → "Imprimir hoja de prueba"):
   - Pasa si **no hay borde blanco** (la franja gris llega al borde) y las **4 marcas de esquina** están
     completas. Recortar 1–3 mm por lado es normal en sin bordes.
   - Falta la línea de 5 mm en algún lado → el driver recorta demasiado: bajar la expansión.
   - Borde blanco o imagen chica → revisar 4×6 sin bordes + Foto; si persiste, "Forzar 4×6 desde la app".
5. Diagnóstico → Impresora debe decir **OK · <nombre> · papel según Preferencias de Windows**.

**Notas de comportamiento:**
- Una impresora USB **apagada o desconectada suele seguir "lista"** en Windows: la app dice "Enviado"
  y el trabajo espera en la cola. Vaciar la cola si no sale nada. Los avisos "fuera de línea / sin
  papel" solo aparecen si Windows los reporta (sin verificar en este hardware).
- Si al cambiar de puerto USB Windows crea "… (Copia 1)": elegir esa cola en Configuración, vaciar la
  cola vieja en Windows y reimprimir desde Historial → Reimprimir lo que no salió. «Reintentar» de la
  Cola ya usa la cola nueva de la misma impresora.
- Timeout de 120 s = "Impresión sin confirmar": revisar la impresora y la cola **antes** de reimprimir.

---

## Cámara

- Usar siempre la **misma cámara en el mismo puerto USB** que en el ensayo. Si cambia el puerto, la
  app la encuentra por **nombre** (si es único).
- La app detecta cámara desconectada, silenciada o congelada (5 s sin cuadros) y se reconecta sola;
  nunca guarda una foto congelada (DEC-025).
- La vista al público abre **la misma** cámara (segunda lectura del dispositivo). Algunos drivers no lo
  permiten: la pública muestra aviso + Reintentar (validar con la cámara del evento).
- iVCam por Wi-Fi exige que su teléfono esté en la misma red; el teléfono de iVCam **no** puede ser el
  control remoto.
- Videos piden 1080p a 30 fps.

---

## Red para el control remoto (teléfono)

- PC y teléfono en la **misma red propia**, en este orden de preferencia: router de viaje (WPA2, sin
  aislamiento de clientes) · hotspot del teléfono de control · zona con cobertura móvil de Windows ·
  Wi-Fi del salón **solo si se probó antes**. **Nunca la Wi-Fi de invitados.**
- Puerto por defecto **41890** (TCP). Alternativos de "Probar otro puerto": 41891, 42890, 43890,
  39890, 45890.
- Prueba desde el teléfono: abrir `http://<IP-de-la-PC>:41890/health` (debe responder JSON).

### Regla de firewall (la ejecuta el owner en PowerShell **como administrador**)

Es un cambio de seguridad del sistema: lo decide y lo corre Miguel. Usar la **ruta explícita** del exe
instalado (`$env:LOCALAPPDATA` apuntaría al perfil del administrador); reemplazar `<usuario>`:

```powershell
# 1) Perfil de la red actual (Pública/Privada)
Get-NetConnectionProfile | Select-Object Name, InterfaceAlias, NetworkCategory

# 2) Una regla Block le gana a una Allow: revisar que no haya ninguna para la app
Get-NetFirewallRule -DisplayName "*photo booth*" | Select-Object DisplayName, Direction, Action, Profile, Enabled

# 3) Permitir el control remoto solo desde la red local
New-NetFirewallRule -DisplayName "MH Photo Booth - Control remoto" -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort 41890,41891,42890,43890,39890,45890 -RemoteAddress LocalSubnet `
  -Profile Private,Public `
  -Program "C:\Users\<usuario>\AppData\Local\Programs\MH Photo Booth Studio\MH Photo Booth Studio.exe"
```

Quitarla después del evento si se quiere: `Remove-NetFirewallRule -DisplayName "MH Photo Booth - Control remoto"`.

---

## Papel

- **4×6 in (10×15 cm) fotográfico.** Una tira 2×6 sale **2 por hoja** (cortar a la mitad); una postal
  4×6 sale sola. `Copias` del evento = hojas.
- Pendiente: marca, gramaje y acabado del papel real; medir el recorte real sin bordes.

---

## Matriz de pruebas de hardware

| Hardware | Prueba | Resultado | Notas |
|---|---|---|---|
| Inyección de tinta | Hoja de prueba 4×6 sin bordes | Pendiente | Criterio arriba |
| Inyección de tinta | 3–5 impresiones (Sesión, auto/pública, teléfono, Historial) | Pendiente | Ensayo del sábado |
| Inyección de tinta | Tira 2×6 → 2 por hoja | Pendiente | Corte al centro |
| Inyección de tinta | Apagada / sin papel / desconectada | Pendiente | Ver cola de Windows |
| Cámara del evento | Preview 30 min + desconectar USB a mitad de sesión | Pendiente | Debe reconectar sin foto congelada |
| Cámara del evento | Vista pública con la misma cámara | Pendiente | 2 monitores |
| Teléfono (Android + iPhone) | Control remoto en la red del evento | Pendiente | TESTING_CHECKLIST §Remoto |

---

## Reglas para desarrollo

- No asumir modelo de cámara ni de impresora: adaptadores y mocks si falta hardware.
- No asumir que sin bordes no recorta, ni que Windows respeta medidas exactas sin probar.
- **Nunca** mandar trabajos de prueba a POS-58 ni a OneNote.
