#!/usr/bin/env python3
"""
Versión ligera para VER de los reels que YA estaban subidos (30-nov-2026).

Los videos nuevos se aligeran solos en el navegador al subirse
(marketing/js/lib/video-ligero.js). Este script hace lo mismo con ffmpeg para
lo que se subió antes: baja el original de R2, arma la copia de 1080p a
~3.5 Mbps con el índice al inicio, la sube a R2 como
marketing/deliverable/<id>.ligero.mp4 y la anuncia en D1 (mkt_deliverables.ligero).
El ORIGINAL no se toca.

Corre en la Mac (no en GitHub Actions): usa la sesión de wrangler del Mac
(`wrangler login`, sin CLOUDFLARE_API_TOKEN) para R2 y un token de D1.

Uso:
  python3 scripts/video_ligero.py --desde 2026-12 [--hasta 2026-12] [--cliente <id>] [--limite N] [--prueba]

Variables:
  D1_TOKEN_FILE  archivo con el token de D1 (por omisión .cloudflare-token-d1 del repo)
  FFMPEG         ruta de ffmpeg (por omisión ~/.ivae-tools/node_modules/ffmpeg-static/ffmpeg)
  WRANGLER_CWD   carpeta desde donde correr `npx wrangler` (por omisión, la raíz del repo)
"""
import argparse
import re
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

CUENTA = '7aee90d926106845a8b519bebe298cda'
BASE_D1 = '5b40b96a-e3f6-4ba3-87d6-4fed5b3911b9'
BUCKET = 'ivae-gallery-photos'
TOPE = 90 * 1024 * 1024            # igual que el navegador; el servidor acepta 95 MB
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def d1(sql, params=None):
    token_file = os.environ.get('D1_TOKEN_FILE') or os.path.join(RAIZ, '.cloudflare-token-d1')
    token = open(token_file).read().strip()
    url = f'https://api.cloudflare.com/client/v4/accounts/{CUENTA}/d1/database/{BASE_D1}/query'
    cuerpo = json.dumps({'sql': sql, 'params': params or []})
    out = subprocess.run(
        ['curl', '-s', '-X', 'POST', url, '-H', 'Authorization: Bearer ' + token,
         '-H', 'Content-Type: application/json', '--data-binary', '@-'],
        input=cuerpo.encode(), capture_output=True, check=True).stdout
    d = json.loads(out)
    if not d.get('success'):
        raise RuntimeError(json.dumps(d.get('errors'), ensure_ascii=False))
    r = d['result'][0]
    return r.get('results', []), r.get('meta', {})


def wrangler(*args):
    env = dict(os.environ)
    env.pop('CLOUDFLARE_API_TOKEN', None)      # la sesión OAuth del Mac, no un token limitado
    # WRANGLER_CWD: una carpeta donde `npx wrangler` ya esté instalado (en un worktree no hay node_modules).
    return subprocess.run(['npx', 'wrangler', *args], cwd=os.environ.get('WRANGLER_CWD') or RAIZ,
                          env=env, capture_output=True, text=True)


def mirar(ffmpeg, ruta):
    """(duración en s, códec, ancho, alto) leídos de la salida de `ffmpeg -i`."""
    t = subprocess.run([ffmpeg, '-hide_banner', '-i', ruta], capture_output=True, text=True).stderr
    m = re.search(r'Duration: (\d+):(\d+):([\d.]+)', t)
    dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else 0.0
    v = re.search(r'Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})', t)
    if not v:
        return dur, None, 0, 0
    return dur, v.group(1), int(v.group(2)), int(v.group(3))


def indice_al_inicio(ruta):
    """True si la caja 'moov' (el índice) aparece antes que 'mdat' (los datos)."""
    with open(ruta, 'rb') as f:
        b = f.read(1 << 20)
    i = 0
    while i + 8 <= len(b):
        n = int.from_bytes(b[i:i + 4], 'big')
        tipo = b[i + 4:i + 8]
        if tipo == b'moov':
            return True
        if tipo == b'mdat':
            return False
        if n == 1 and i + 16 <= len(b):
            n = int.from_bytes(b[i + 8:i + 16], 'big')
        if n < 8:
            return False
        i += n
    return False


def reacomodar(ffmpeg, origen, destino):
    # Mismo video y mismo audio, sin recomprimir: solo el índice al INICIO.
    subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-i', origen,
                    '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', destino], check=True)


def recomprimir(ffmpeg, origen, destino):
    # Lado largo a 1920 (sin agrandar), H.264 de calidad constante (CRF 23) con tope
    # de 3.5 Mbps: un video sencillo pesa menos que el tope en vez de inflarse hasta
    # él. Cuadro clave cada 2 s (saltar responde rápido), AAC 128k, índice al INICIO.
    vf = "scale=w='if(gte(iw,ih),min(iw,1920),-2)':h='if(gte(iw,ih),-2,min(ih,1920))'"
    subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-i', origen,
                    '-map', '0:v:0', '-map', '0:a:0?', '-vf', vf,
                    '-c:v', 'libx264', '-preset', 'medium', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
                    '-crf', '23', '-maxrate', '3500k', '-bufsize', '7000k',
                    '-force_key_frames', 'expr:gte(t,n_forced*2)',
                    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
                    '-movflags', '+faststart', destino], check=True)


def armar(ffmpeg, origen, destino):
    """Arma la versión ligera. Devuelve (modo, motivo): modo None = no hace falta."""
    dur, codec, w, h = mirar(ffmpeg, origen)
    if not dur or not codec:
        raise RuntimeError('no se pudo leer el video')
    tam = os.path.getsize(origen)
    mbps = tam * 8 / dur / 1e6
    ya_ligero = max(w, h) <= 1920 and mbps <= 6 and codec == 'h264'
    if ya_ligero:
        # Recomprimirlo lo haría MÁS pesado (30-nov: referencias de 5-6 MB salían de 35-45 MB).
        if indice_al_inicio(origen):
            return None, f'ya era ligero ({w}x{h}, {mbps:.1f} Mbps) y con el índice al inicio'
        reacomodar(ffmpeg, origen, destino)
        return 'reacomodado', f'{w}x{h}, {mbps:.1f} Mbps'
    recomprimir(ffmpeg, origen, destino)
    if os.path.getsize(destino) <= tam * 0.9:
        return 'recomprimido', f'{w}x{h}, {mbps:.1f} Mbps'
    # No ahorró ni el 10 %: si es H.264, al menos el índice al inicio.
    if codec == 'h264' and not indice_al_inicio(origen):
        reacomodar(ffmpeg, origen, destino)
        return 'reacomodado', 'recomprimir no ahorraba'
    return None, f'recomprimir no ahorraba ({w}x{h}, {mbps:.1f} Mbps)'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--desde', required=True, help='mes AAAA-MM')
    ap.add_argument('--hasta', help='mes AAAA-MM (por omisión, el mismo que --desde)')
    ap.add_argument('--cliente', help='solo esta marca (client_id)')
    ap.add_argument('--limite', type=int, default=0)
    ap.add_argument('--prueba', action='store_true', help='convierte pero no sube ni anuncia')
    a = ap.parse_args()
    hasta = a.hasta or a.desde
    ffmpeg = os.environ.get('FFMPEG') or os.path.expanduser('~/.ivae-tools/node_modules/ffmpeg-static/ffmpeg')
    if not os.path.exists(ffmpeg):
        sys.exit('No encuentro ffmpeg: define FFMPEG')

    sql = ("SELECT id, client_id, month, title, video_ext, updated_at FROM mkt_deliverables "
           "WHERE type = 'reel' AND video_ext IS NOT NULL AND ligero = 0 AND month >= ? AND month <= ?")
    params = [a.desde, hasta]
    if a.cliente:
        sql += ' AND client_id = ?'
        params.append(a.cliente)
    sql += ' ORDER BY month, created_at'
    filas, _ = d1(sql, params)
    if a.limite:
        filas = filas[:a.limite]
    print(f'{len(filas)} reels sin versión ligera entre {a.desde} y {hasta}', flush=True)

    tmp = tempfile.mkdtemp(prefix='video-ligero-')
    hechos = fallos = 0
    try:
        for i, f in enumerate(filas, 1):
            rid, ext = f['id'], f['video_ext']
            etiqueta = f"[{i}/{len(filas)}] {f['month']} {rid[:8]} {(f.get('title') or '')[:30]}"
            orig = os.path.join(tmp, f'{rid}.{ext}')
            lig = os.path.join(tmp, f'{rid}.ligero.mp4')
            t0 = time.time()
            try:
                r = wrangler('r2', 'object', 'get', f'{BUCKET}/marketing/deliverable/{rid}.{ext}', '--remote', '--file', orig)
                if r.returncode != 0 or not os.path.exists(orig):
                    raise RuntimeError('no se pudo bajar el original: ' + (r.stderr or r.stdout)[-200:])
                modo, motivo = armar(ffmpeg, orig, lig)
                if modo is None:
                    # -1 = revisado y no hace falta: no se vuelve a bajar en la próxima corrida.
                    if not a.prueba:
                        d1('UPDATE mkt_deliverables SET ligero = -1 WHERE id = ? AND video_ext = ? AND updated_at = ? AND ligero = 0',
                           [rid, ext, f['updated_at']])
                    print(f'{etiqueta}: sin cambios, {motivo}', flush=True)
                    hechos += 1
                    continue
                tam_o, tam_l = os.path.getsize(orig), os.path.getsize(lig)
                if tam_l > TOPE:
                    raise RuntimeError(f'la versión ligera pesa {tam_l / 1e6:.0f} MB (tope 90)')
                if a.prueba:
                    print(f'{etiqueta}: PRUEBA {modo}: {tam_o / 1e6:.0f} MB → {tam_l / 1e6:.1f} MB en {time.time() - t0:.0f} s', flush=True)
                    hechos += 1
                    continue
                r = wrangler('r2', 'object', 'put', f'{BUCKET}/marketing/deliverable/{rid}.ligero.mp4', '--remote',
                             '--file', lig, '--content-type', 'video/mp4',
                             '--cache-control', 'public, max-age=31536000, immutable')
                if r.returncode != 0:
                    raise RuntimeError('no se pudo subir: ' + (r.stderr or r.stdout)[-200:])
                # Candado: solo se anuncia si el original sigue siendo el mismo que se convirtió.
                _, meta = d1('UPDATE mkt_deliverables SET ligero = ? WHERE id = ? AND video_ext = ? AND updated_at = ? AND ligero = 0',
                             [int(time.time()), rid, ext, f['updated_at']])
                if not meta.get('changes'):
                    raise RuntimeError('el original cambió mientras se convertía: no se anunció')
                print(f'{etiqueta}: {modo}: {tam_o / 1e6:.0f} MB → {tam_l / 1e6:.1f} MB en {time.time() - t0:.0f} s', flush=True)
                hechos += 1
            except Exception as e:      # uno que falla no detiene a los demás
                fallos += 1
                print(f'{etiqueta}: FALLÓ: {e}', flush=True)
            finally:
                for p in (orig, lig):
                    try:
                        os.remove(p)
                    except OSError:
                        pass
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f'Listo: {hechos} con versión ligera, {fallos} con falla.', flush=True)
    sys.exit(1 if fallos else 0)


if __name__ == '__main__':
    main()
