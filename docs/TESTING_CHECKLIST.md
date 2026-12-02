# TESTING_CHECKLIST.md — Checklist de Pruebas

## Objetivo

Garantizar que la app pueda usarse en un evento real sin fallos críticos. Las pruebas automáticas
(`npm run typecheck && npm run lint && npm test`, hoy 482 pruebas) **no sustituyen** el ensayo físico.

---

## Ensayo del sábado 5-dic (con la app INSTALADA nueva y el hardware real)

Anotar fecha, hora, red y modelo de impresora/teléfonos. **Nunca imprimir a POS-58 ni OneNote.**

### A. Antes de empezar
- [ ] App reconstruida y reinstalada con la app cerrada; Configuración → "Acerca de" muestra la ruta
      de datos correcta.
- [ ] Copia del data root a USB hecha (con la app cerrada).
- [ ] Evento del sábado creado **con internet**; aparece "Folio del evento".
- [ ] Plantilla real asignada; slots de foto = fotos por sesión (contar a mano).
- [ ] Si la plantilla usa `{event_date}`: sale **5 de diciembre de 2026** (no el 4).
- [ ] 2º monitor en "Extender" antes de abrir la app.

### B. Impresora
- [ ] Driver instalado; Preferencias de Windows: 4×6 sin bordes, papel fotográfico, calidad Foto.
- [ ] Configuración → Impresora: la inyección de tinta elegida; "Imprimir directo"; Acomodo
      Automático; Papel "El de Windows".
- [ ] Hoja de prueba: sin borde blanco, 4 marcas de esquina completas, línea de 5 mm visible.
- [ ] **Una foto real de invitado con la plantilla real:** revisar los 4 bordes. Si hay filo blanco
      (~2–3 mm), subir la «Ampliación/Expansión» sin bordes del driver y repetir.
- [ ] Cronometrar una impresión real: del toque en Imprimir a que sale la hoja.
- [ ] Impresión → Cola → «Reintentar» con doble clic en un trabajo fallido: sale **una** sola hoja.
- [ ] Diagnóstico → Impresora en OK con el nombre correcto.
- [ ] Sesión → **Imprimir**: toast verde "Enviado a <impresora> · 1 copia"; sale la hoja; tira 2×6 sale
      2 por hoja.
- [ ] Modo automático + vista pública → botón **Imprimir**: imprime **una** vez; un 2º toque no imprime
      y el operador ve "Esta sesión ya se imprimió". Tocar el fondo no imprime.
- [ ] Botonera (Enter) en revisión: imprime una vez (con foco en la pública).
- [ ] **Historial → Reimprimir**: sale otra hoja.
- [ ] Apagar la impresora y pulsar Imprimir: anotar qué pasa (cola de Windows); vaciar la cola.
- [ ] Copias del evento = 2 → salen 2 hojas.

### C. Cámara
- [ ] Preview estable 30 min (Sesión y vista pública con la misma cámara).
- [ ] Desconectar el USB a mitad de sesión: "Reconectando…", **no** guarda foto congelada; al
      reconectar, "Reconectar cámara" sigue con la misma cámara.
- [ ] Rotación/zoom/espejo: la foto guardada = lo que se ve.
- [ ] Si se usa **Modo doble**: con las cámaras ya elegidas, salir y volver a entrar; las dos vistas
      dicen «· 1920×1080».
- [ ] Modo evento abierto: pulsar Ctrl+R en la ventana del operador (¿recarga?). Cerrar la ventana del
      operador: se cierra toda la app (también la Vista al público) y al reabrir aparece el operador.

### D. QR / web (si se publica)
- [ ] Una publicación real con imagen sintética: QR escaneable, la página abre la foto (`final.jpg`).
- [ ] Dos invitados seguidos con red lenta: el 2º **nunca** ve el QR del 1º.
- [ ] "QR al terminar": el reinicio empieza al aparecer el QR; el fondo no lo cierra.
- [ ] Cronometrar cuánto tarda una publicación en la red del salón.
- [ ] Al cierre: Página web → "Reintentar pendientes" sin subidas en curso; revisar Historial.

### E. Control remoto (solo si se usará; Go/No-Go)
- [ ] Regla de firewall creada por el owner (HARDWARE.md) y sin reglas Block.
- [ ] Activar → escanear QR con Android y con iPhone: "Conectado" sin teclear el PIN.
- [ ] Otro teléfono con la URL escrita + PIN: los dos ven el estado.
- [ ] Modo manual: **Tomar foto** inicia en la PC; el teléfono ve "Foto i de N" y la cuenta regresiva.
- [ ] Revisión: **Imprimir** muestra el resultado real en el teléfono; **Siguiente** vuelve al inicio;
      el QR del teléfono coincide con el de la PC.
- [ ] Lo mismo en modo automático y en Modo evento; Videos/Modo doble: Iniciar/Detener video, REC.
- [ ] Con la PC en Configuración: el teléfono muestra «Esperando a la PC · Abre Sesión de fotos o
      Videos en la PC» y «Tomar foto» queda desactivado.
- [ ] Bloquear el teléfono 1 min y volver: reconecta en < 5 s.
- [ ] 6 PIN erróneos desde un 3er equipo: queda bloqueado y la PC avisa; los demás siguen.
- [ ] Desactivar: el teléfono dice "Control remoto desactivado en la PC".
- [ ] 30 min con 10+ sesiones sin desconexiones.

### F. Simulación del evento
- [ ] 20–30 sesiones seguidas en modo manual con impresión.
- [ ] Repetir foto y Repetir sesión (antes de imprimir): el diálogo avisa; nada raro en Historial.
- [ ] Desconectar internet: captura, guardado e impresión siguen.
- [ ] Reiniciar la app: no se pierde nada.
- [ ] Copia final del data root a USB.

---

## Checklist general antes de cualquier evento

- [ ] La app abre sin errores y funciona sin internet.
- [ ] Evento, plantilla, fotos por sesión, copias y QR correctos.
- [ ] La cámara muestra preview; la impresora está configurada y pasó la hoja de prueba.
- [ ] Hay espacio en disco; respaldo hecho.
- [ ] El operador sabe iniciar, repetir, imprimir y reimprimir (USER_GUIDE).

## Pruebas de plantillas / composición
- [ ] Importar PNG y JPG; slots de 2/3/4 fotos y de QR; persisten al reabrir.
- [ ] PNG final, JPG final (zonas transparentes en **blanco**, no negro) y miniatura.
- [ ] 20 resultados seguidos sin degradar.

## Pruebas de historial
- [ ] Ver sesiones y videos, miniaturas, QR/folio, originales, reimprimir, exportar, orden por fecha,
      persistencia tras reiniciar.

## Pruebas de empaque
- [ ] `npm run build` limpio; `out/` copiado a las copias de la app; `node_modules/ws` presente.
- [ ] Instalar con la app cerrada; abrir sin entorno de desarrollo; versión y ruta de datos correctas.
- [ ] Smoke: `http://127.0.0.1:41890/health` responde con el remoto activo.
