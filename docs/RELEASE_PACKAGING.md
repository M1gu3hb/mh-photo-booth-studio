# RELEASE_PACKAGING.md — Empaquetado y Distribución

## Objetivo

Preparar la app para instalarse y usarse en Windows fuera del entorno de desarrollo.

---

## Tipos de release

### Portable

Carpeta o ejecutable que puede abrirse sin instalador.

Útil para pruebas y eventos rápidos.

### Instalador

Instalador Windows para uso más profesional.

Útil para distribución comercial.

---

## Procedimiento actual (ensamblado manual, DEC-019/020) — vigente 2026-12-02

electron-builder no corre en este entorno; se actualiza la app ya ensamblada en `release/`.

1. **Gate:** `npm run typecheck ; npm run lint ; npm test` (0 errores, todas las pruebas) y
   `npm run build` (genera `out/`).
2. **Dependencias runtime:** la rama `feat/rebuild-evento-5dic` **no agregó dependencias**. La página
   del control remoto va dentro de `out/main/index.js`. Comprobar que existan en
   `release/MH Photo Booth Studio-win32-x64/resources/app/node_modules/`: `better-sqlite3`, `ws`,
   `@vercel/blob` (y sus transitivas), `adm-zip`, `image-size`, `qrcode`. Si un día se agrega una dep
   runtime, copiarla también (copiar solo `out/` ya no basta).
3. **Copiar `out/`** a `release/MH Photo Booth Studio-win32-x64/resources/app/out` (y a
   `dist-packager/MH Photo Booth Studio-win32-x64/resources/app/out` si se mantiene esa copia).
   Verificar que el md5 de `out/main/index.js` sea igual en las copias.
4. **Regenerar el ZIP** `release/MH-Photo-Booth-Studio-1.0.0-win-x64-Installer.zip`. Antes, copiar el
   ZIP anterior **fuera de D:** como respaldo.
5. **Reinstalar con la app CERRADA:** en el Administrador de tareas no debe aparecer **«Electron»**
   (pestaña Detalles: «MH Photo Booth Studio.exe»); si aparece, Finalizar tarea. Luego `release/Instalar.bat`.
   `Install.ps1` borra `%LOCALAPPDATA%\Programs\MH Photo Booth Studio` sin revisar si corre (GAP4-10).
   Los datos del usuario no se tocan.
6. **Smoke de la app instalada:** abre, versión y ruta de datos en "Acerca de"; Configuración →
   Impresora lista las impresoras; Activar el control remoto y abrir `http://127.0.0.1:41890/health`
   (JSON) y `http://127.0.0.1:41890/` (página con CSP); desactivar.
7. **Firewall:** la primera vez que el exe instalado escucha, Windows puede preguntar; la regla
   explícita para el control remoto está en `docs/HARDWARE.md` (la corre el owner como admin).
8. Verificaciones headless del código fuente: `PBS_DATA_ROOT` aislado + `PBS_SMOKE_*` (`docs/PROMPTS.md`).
   **Nunca** sobre el data root real del owner.

> Todas las builds se llaman 1.0.0 (INFRA-11): anotar en CHANGELOG la fecha y el commit de cada
> reinstalación.

---

## Versionado

Usar semver:

```txt
0.1.0
0.2.0
1.0.0
```

### Reglas

- `0.x`: desarrollo.
- `1.0.0`: primer release estable para evento real.
- Patch: bugs.
- Minor: funciones.
- Major: cambios incompatibles.

---

## Información visible

La app debe mostrar:

- nombre,
- versión,
- build,
- fecha de build,
- ambiente,
- ruta de datos.

---

## Build checklist

- [ ] Typecheck.
- [ ] Lint.
- [ ] Tests.
- [ ] Build renderer.
- [ ] Build Electron.
- [ ] Probar app empaquetada.
- [ ] Probar rutas de datos.
- [ ] Probar cámara.
- [ ] Probar impresión.
- [ ] Probar offline.
- [ ] Actualizar changelog.

---

## Instalador

Opciones futuras:

- electron-builder,
- NSIS,
- MSI si se requiere.

Debe permitir:

- instalar,
- actualizar,
- desinstalar,
- mantener datos de usuario salvo confirmación.

---

## Migraciones

Si cambia la base de datos:

- correr migraciones al iniciar,
- hacer backup previo,
- registrar versión de schema,
- no romper datos existentes.

---

## Exportación para soporte

La app debe permitir exportar diagnóstico:

```txt
diagnostics_<date>.zip
```

Incluye:

- logs,
- versión,
- configuración,
- estado de hardware,
- últimos errores.

No incluir fotos salvo que el usuario lo elija.

---

## Release notes

Cada release debe documentar:

- cambios,
- bugs corregidos,
- funciones nuevas,
- riesgos conocidos,
- pasos de actualización.

---

## Criterios para 1.0.0

- Flujo completo de evento.
- Captura estable.
- Composición estable.
- Impresión estable.
- Reimpresión.
- Historial.
- Offline.
- Instalador o portable probado.
- Documentación básica.
- Checklist de evento real aprobado.
