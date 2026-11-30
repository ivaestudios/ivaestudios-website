# Librerías de terceros (sin modificar)

## mediabunny-1.66.0.min.js
- Qué hace: lee, convierte y escribe video en el navegador con WebCodecs. La app
  la usa SOLO para armar la versión ligera de un video recién subido
  (`js/lib/video-ligero.js`); se carga bajo demanda, nunca al abrir la app.
- Origen: paquete npm `mediabunny@1.66.0`, archivo `dist/bundles/mediabunny.min.mjs`,
  copiado sin cambios. Integridad del paquete (npm):
  `sha512-0Zff/qLkY1ZRyjBEt2vQjLeMigmU/dFKwJLpiPyCiskIel2f2R2kqMxaLYbeHN+rmyz4PVwwLSnU9anjUHHeJQ==`
- Licencia: Mozilla Public License 2.0 (https://mozilla.org/MPL/2.0/). El código
  fuente está en https://github.com/Vanilagy/mediabunny. Si se modifica este
  archivo, los cambios deben publicarse bajo la misma licencia.
- Usa workers creados desde `blob:`: por eso el CSP de /marketing/* trae
  `worker-src 'self' blob:`.
