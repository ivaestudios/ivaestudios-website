-- Versión ligera para VER los videos (30-nov-2026, "que no se trabe, que sea
-- súper rápido"). Los reels llegan en 4K a 20-31 Mbps con el índice al final del
-- archivo: en el celular se quedaban cargando. Junto al original se guarda una
-- copia de 1080p a ~3.5 Mbps con el índice al inicio, solo para reproducir; el
-- original sigue siendo lo que se descarga y lo que se publica.
--   mkt_deliverables.ligero    → marketing/deliverable/<id>.ligero.mp4
--   mkt_posts.video_ligero     → marketing/video/<id>.ligero.mp4
-- Valor: 0 = no hay copia ligera; N > 0 = segundos Unix de cuando se guardó;
-- -1 = revisado y no hace falta (el original ya era ligero y con el índice al inicio).
-- Ese número va en la URL (?v=N), así que una copia nueva nunca choca con la
-- vieja en la caché de Cloudflare ni en la del navegador.
-- Solo agrega columnas: no toca ningún dato existente.
ALTER TABLE mkt_deliverables ADD COLUMN ligero INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mkt_posts ADD COLUMN video_ligero INTEGER NOT NULL DEFAULT 0;
