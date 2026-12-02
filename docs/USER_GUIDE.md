# Guía del operador — MH Photo Booth Studio

Guía para operar la cabina en un evento real (actualizada 2026-12-02). Capturar, guardar, imprimir y
reimprimir funcionan **sin internet**; el QR/folio web y el control por teléfono necesitan red.

---

## 1. Instalación (Windows)

- **Instalador por usuario (sin admin):** doble clic en `release/Instalar.bat` (corre `Install.ps1`).
  Instala en `%LOCALAPPDATA%\Programs\MH Photo Booth Studio` con accesos en Menú Inicio y Escritorio.
- **Cierra la app antes de reinstalar** (el instalador borra la carpeta sin revisar si está abierta).
- Los datos viven en `Documentos/PhotoBoothData` (fotos, base de datos, `exports/`, `logs/`).
  Verifica la ruta en Configuración → "Acerca de". No uses "Cambiar carpeta de datos" en semana de evento.

---

## 2. Preparar el evento (modo administración)

1. **Plantillas:** sube el PNG/JPG, marca los recuadros de **foto** (cuenta que sean tantos como
   fotos por sesión: la app aún no lo valida) y, si aplica, el de QR y textos.
2. **Eventos → Nuevo evento:** nombre, tipo, **fecha** (sale tal cual, día local), fotos por sesión,
   **copias** (= hojas 4×6, ver §5), plantilla, y si se publica en la web. Créalo **con internet** si
   vas a usar QR: debe aparecer "Folio del evento".
3. **Configuración → Cámara:** elige la cámara y "Probar cámara". Usa siempre el mismo puerto USB.
4. **Configuración → Impresora:** ver §3 (obligatorio antes del evento).
5. **Configuración → Control remoto:** solo si lo vas a usar (ver §8).
6. **Diagnóstico:** todo en OK; **Impresora debe decir OK con el nombre de tu impresora de fotos**.
   "Probar impresión" abre Configuración (ahí está la hoja de prueba).

---

## 3. Impresora de fotos (inyección de tinta, papel 4×6)

1. **Instala el driver** de la impresora (Epson/Canon/HP) y conéctala.
2. En **Windows → Configuración → Impresoras → (tu impresora) → Preferencias de impresión**:
   papel **4×6 / 10×15 cm SIN BORDES**, tipo **papel fotográfico**, calidad **Foto**. Recomendado:
   déjala como **predeterminada** de Windows (así un Ctrl+P de emergencia tampoco va a la de recibos).
3. En la app: **Configuración → Impresora**:
   - **Impresora fotográfica:** elige la inyección de tinta. "Al pulsar Imprimir" cambia solo a
     **Imprimir directo**.
   - **Acomodo en la hoja 4×6:** "Automático (tira → 2, postal → 1)".
   - **Papel 4×6:** "El de Windows (recomendado)".
   - **Nunca elijas POS-58 ni OneNote:** salen marcadas "no apta para fotos"; la app no les manda
     fotos (cambia a "Solo guardar imagen") y bloquea la hoja de prueba.
4. **Imprimir hoja de prueba** y revisa:
   - **Sin borde blanco:** la franja gris llega al borde del papel. Es **normal** que se recorten 1–3 mm.
   - Las **4 marcas negras de esquina completas**.
   - Si falta la línea de 5 mm en algún lado, el driver recorta de más: baja la "expansión" sin bordes
     en las Preferencias de la impresora.
   - Si hay borde blanco o la foto sale chica: revisa 4×6 sin bordes + Foto en las Preferencias, o
     cambia "Papel 4×6" a **"Forzar 4×6 desde la app"** y repite la prueba.
   - La hoja de prueba llega al borde, pero la hoja del invitado lleva un margen blanco de ~2–3 mm
     puesto por la app. En el ensayo imprime **una foto real con la plantilla real** y revisa los
     bordes; si se ve un filo blanco, sube la «Ampliación/Expansión» sin bordes en las Preferencias de
     la impresora y repite.
5. Si Windows crea otra cola al cambiar de USB (p. ej. "EPSON … (Copia 1)"), elígela aquí y **vacía la
   cola vieja** en Windows (Impresoras → abrir la cola vieja → Cancelar todos los documentos), para que
   esas hojas no salgan después mezcladas con otros invitados. «Reintentar» de la Cola ya usa la cola
   nueva de esa misma impresora; lo que no salió también se puede reimprimir desde **Historial →
   Reimprimir**. Mejor: usa siempre el mismo puerto USB que en el ensayo.

---

## 4. Operar (modo evento)

1. Dashboard → **"Modo evento (pantalla completa)"**. Conecta el 2º monitor (Win+P → **Extender**)
   **antes** de abrir la app.
2. Revisa **Modo automático** y **QR al terminar** cada vez que entres (no se guardan).
3. **Iniciar sesión** → pose, cuenta regresiva y flash por foto → composición → **revisión**.
4. En revisión: **Imprimir (1 hoja)**, **Repetir** una foto, **Repetir sesión** (pide confirmación y
   borra para siempre) o **Siguiente** para el próximo invitado.
5. **Modo manual (recomendado):** el QR se queda en la vista al público hasta que pulses Siguiente.
   **Modo automático:** el invitado usa la vista pública (botón Imprimir o la botonera Enter/Espacio);
   tocar el fondo **no** imprime ni cierra el QR. La botonera solo funciona si la ventana pública tiene
   el foco.
6. Salir: "Salir del modo evento" (pide confirmación).

> Las fotos y la hoja se guardan **antes** de imprimir. Un fallo de impresión o de internet nunca borra nada.

---

## 5. Imprimir y reimprimir

- **Copias = hojas 4×6.** Con una tira 2×6 cada hoja trae **2 tiras iguales** (córtala a la mitad):
  Copias = 1 ya da 2 tiras. El botón dice "Imprimir (1 hoja)" / "Imprimir (N hojas)".
- **El invitado (vista pública, botonera, teléfono) imprime una sola vez por sesión.** Toques extra se
  ignoran y verás "Esta sesión ya se imprimió". Para otra copia: **Imprimir** en la pantalla del
  operador o **Historial → Reimprimir**.
- Avisos que verás:
  - Verde **"Enviado a <impresora> · N copia(s)"**: llegó a la cola de Windows. Si no sale, revisa que
    esté encendida y la cola de impresión de Windows.
  - Amarillo **"Hoja guardada como imagen en exports"**: no hay impresora configurada (o elegiste
    "Solo guardar imagen"). No se imprimió nada.
  - Ámbar **"Impresión sin confirmar"** (el driver no respondió en 120 s): la foto **puede salir
    igual**. Mira la impresora y la cola de Windows **antes** de reimprimir.
  - Rojo con el motivo real (p. ej. "No se encuentra la impresora …"): el trabajo queda en
    **Impresión → Cola** con el motivo y **Reintentar**; detalle en `logs/print.log`.
- **Impresora apagada o desconectada:** Windows suele seguir mostrándola "lista"; la app dirá
  "Enviado" y el trabajo **espera en la cola** (saldrá al volver, quizá mezclado con otros). Si no sale
  nada: revisa la impresora y vacía la cola (Configuración de Windows → Impresoras → abrir cola →
  Cancelar todos los documentos). "No se encuentra la impresora" solo aparece si la cola no existe.
- **Plan B:** Historial → "Ver foto" → Ctrl+P, o imprimir `outputs\session_<id>\final.jpg`.

---

## 6. QR y página web

- El QR aparece cuando termina la subida ("Subiendo a la página web…"). La app **nunca** muestra el QR
  de un invitado anterior.
- "QR al terminar" (automático): la pantalla espera el QR; el reinicio de 20 s empieza cuando el QR
  aparece (tope de 135 s si la red está lenta). Si falla, la vista pública le pide al invitado que
  pregunte al operador.
- **Repetir foto** después de publicar: se vuelve a subir con el **mismo folio**; la página puede
  tardar unos minutos en mostrar la nueva.
- No hay reintento automático: **Página web → "Reintentar pendientes"** al cierre (no toca lo que sigue
  subiendo; se deshabilita mientras hay subidas en curso).
- **Privacidad:** quien tenga un folio individual puede llegar a la galería del evento (WEB-01). Avisa
  al anfitrión que es una **galería compartida**, o no publiques.

---

## 7. Cámara

- La insignia dice **Cámara lista / Reconectando… / Cámara desconectada / Cámara con error**. La app
  se reconecta sola y **nunca guarda una foto de una cámara caída o congelada**.
- **"Reconectar cámara"** a mitad de sesión reabre la **misma** cámara.
- Si cambias de puerto USB, la app la encuentra por nombre. Si falta, usa la predeterminada con aviso
  y vuelve sola a la elegida al conectarla (entre invitados).
- La vista al público abre la misma cámara; si falla muestra un aviso con **Reintentar**.

---

## 8. Control desde el teléfono (opcional)

1. Conecta la PC y el teléfono a la **misma red Wi-Fi propia** (router de viaje o hotspot del
   teléfono). **Nunca la Wi-Fi de invitados del salón.**
2. **Configuración → Control remoto → Activar control remoto.** Escanea el **QR** con la cámara del
   teléfono: abre la página ya con el PIN. O escribe la dirección `http://<IP>:41890/` y el **PIN** de 6
   números. Si la PC tiene varias redes, elige la del teléfono en "Red de la PC".
3. Deja abierta en la PC **Sesión de fotos, Modo evento, Videos o Modo doble**. Botones del teléfono:
   **Tomar foto**, **Imprimir** (una vez por sesión), **Siguiente**, **Iniciar/Detener video**,
   **Mostrar QR en grande** (QR del último invitado). Si la pantalla no está abierta, el teléfono
   muestra «Esperando a la PC» y desactiva Tomar foto.
4. Máximo **3 teléfonos**. 5 PIN incorrectos bloquean ese equipo; si la PC avisa de muchos intentos,
   **Desactivar** y volver a activar (PIN nuevo).
5. Sube el bloqueo de pantalla del teléfono a 10 min; la página se reconecta sola.
6. Si no abre: misma red, que la red no aísle equipos, regla de firewall (HARDWARE.md, la corre el
   owner como administrador). Si el puerto está ocupado, la tarjeta ofrece **"Probar otro puerto"**.
7. **Desactívalo al terminar.** El PIN cambia en cada activación.

---

## 9. Reglas del operador para el sábado

- App **reinstalada** con esta versión y hoja de prueba OK antes de abrir puertas.
- Operar en **modo manual**; no pulsar Siguiente mientras diga "Subiendo…" si el invitado espera su QR.
- No usar **Repetir sesión** después de imprimir o mostrar el QR; no editar ni borrar plantillas
  durante el evento.
- No abrir Historial ni Impresión durante sesiones en vivo (cargan todas las miniaturas).
- No minimizar ni tapar la ventana del operador; tapa de la laptop abierta.
- Si la ventana del operador queda en blanco: pulsa **Ctrl+R** (si el ensayo confirmó que recarga).
  Si no vuelve: **cierra la ventana del operador**; eso cierra toda la app, también la Vista al
  público. Reabre la app. Si no abre: Administrador de tareas → busca **«Electron»** (pestaña Detalles:
  «MH Photo Booth Studio.exe») → Finalizar tarea, y reabre. Las fotos ya guardadas no se pierden.
- «Reintentar» en Impresión → Cola: **un solo clic** y espera el aviso. Si dice «Impresión sin
  confirmar», revisa la impresora y la cola de Windows antes de reimprimir.
- Control remoto solo si pasó la prueba con teléfono real; si no, apagado.
- Al terminar: "Reintentar pendientes", desactivar el remoto, cerrar la app y **copiar el data root a un USB**.

---

## 10. Historial, marca y respaldo

- **Historial:** fotos y videos en orden; **Reimprimir** (nuevo trabajo con la impresora configurada),
  **QR / Folio**, originales, exportar (.zip), archivar.
- **Configuración → Marca:** nombre visible, venue, bienvenida y logo.
- **Respaldo:** no hay copia automática fuera de la PC: copia `PhotoBoothData` completa a un USB.

---

## 11. Si algo falla

- Los mensajes dicen **qué pasó** y **qué hacer**. La app no se cierra por errores recuperables.
- Logs en `<datos>\logs\` (`print.log`, `errors.log`, `app.log`). Exporta el diagnóstico desde
  Diagnóstico → "Exportar diagnóstico".
