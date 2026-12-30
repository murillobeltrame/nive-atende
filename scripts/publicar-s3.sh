#!/bin/bash
# Coloca uma versão do Nive Atende no S3 da Nive, de onde o ERP (Utilidades) e os programas
# instalados baixam. Rodar no Mac, depois que o Actions "Instaladores" publicar a Release.
#   bash scripts/publicar-s3.sh v0.15.0
set -euo pipefail
TAG="${1:?informe a versão, ex.: v0.15.0}"
V="${TAG#v}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Versão inválida: $TAG"; exit 1; }
VPS="${NIVE_VPS:-nive-vps}"
EXE="Nive-Atende-$V-win-x64.exe"
DMG="Nive-Atende-$V-mac-arm64.dmg"

TMP="$(mktemp -d)"
REMOTE=""
trap 'rm -rf "$TMP"; [[ -z "$REMOTE" ]] || ssh "$VPS" "rm -rf $REMOTE"' EXIT

gh release download "v$V" -R murillobeltrame/nive-atende -D "$TMP"
for f in "$EXE" "$EXE.blockmap" "$DMG" latest.yml; do
  [[ -s "$TMP/$f" ]] || { echo "Falta $f na Release v$V"; exit 1; }
done
grep -qx "version: $V" "$TMP/latest.yml" || { echo "latest.yml é de outra versão"; exit 1; }
grep -qF "$(openssl dgst -sha512 -binary "$TMP/$EXE" | base64 | tr -d '\n')" "$TMP/latest.yml" \
  || { echo "O instalador do Windows não confere com o latest.yml"; exit 1; }

REMOTE="$(ssh "$VPS" 'mktemp -d /tmp/nive-atende-s3.XXXXXX')"
scp -q "$TMP/$EXE" "$TMP/$EXE.blockmap" "$TMP/$DMG" "$TMP/latest.yml" "$VPS:$REMOTE/"
# latest.yml por último: só anuncia a versão com os instaladores já no lugar
for f in "$EXE" "$EXE.blockmap" "$DMG" latest.yml; do
  ssh "$VPS" "bash /var/www/sistemaloja/deploy/installers-s3.sh put $REMOTE/$f nive-atende/$f"
done
echo "✔ Nive Atende $V no S3. Conferir: https://erp.nivesistemas.com.br/downloads/nive-atende.json"
