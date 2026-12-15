#!/bin/sh
# Gera um vídeo de teste com fala (voz do macOS) e pausas conhecidas, para testar a detecção de silêncio.
# Pausas: 1,5 s e 2,0 s. A imagem (testsrc) mostra um contador de segundos. Uso: sh scripts/gerar-video-teste.sh
set -e
OUT="$(dirname "$0")/../fixtures/media"
mkdir -p "$OUT"
say -v Luciana -o "$OUT/fala.aiff" \
  "Olá, este é um vídeo de teste. [[slnc 1500]] Agora veio uma pausa curta. [[slnc 2000]] E esta foi uma pausa longa. Fim."
ffmpeg -y -loglevel error -f lavfi -i "testsrc=s=1280x720:r=30" -i "$OUT/fala.aiff" \
  -shortest -c:v libx264 -pix_fmt yuv420p -c:a aac "$OUT/fala-com-pausas.mp4"
rm "$OUT/fala.aiff"
echo "Gerado: $OUT/fala-com-pausas.mp4"

# Música de teste (Fase 6): dois tons por 15 s, com fade.
ffmpeg -y -loglevel error -f lavfi -i "sine=frequency=220:duration=15" -f lavfi -i "sine=frequency=330:duration=15" \
  -filter_complex "[0][1]amix=inputs=2,volume=0.6,afade=t=in:d=1,afade=t=out:st=14:d=1" -c:a libmp3lame -b:a 128k "$OUT/musica-teste.mp3"
echo "Gerado: $OUT/musica-teste.mp3"

# Vídeo com takes repetidos (T5.6): duas frases começadas, abandonadas e regravadas.
say -v Luciana -o "$OUT/takes.aiff" \
  "Bom dia, hoje vamos falar. [[slnc 1500]] Bom dia, hoje vamos falar sobre edição de vídeo. [[slnc 1500]] O primeiro passo é. [[slnc 1500]] O primeiro passo é cortar as pausas. [[slnc 1500]] Obrigado por assistir."
ffmpeg -y -loglevel error -f lavfi -i "testsrc=s=1280x720:r=30" -i "$OUT/takes.aiff" \
  -shortest -c:v libx264 -pix_fmt yuv420p -c:a aac "$OUT/fala-com-takes.mp4"
rm "$OUT/takes.aiff"
echo "Gerado: $OUT/fala-com-takes.mp4"
