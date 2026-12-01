#!/usr/bin/env bash
# Construit dist/quai_<version>_amd64.deb : Quai installé dans /opt/Quai, comme VS Code ou Claude.
# Installation : sudo apt install ./dist/quai_<version>_amd64.deb
set -euo pipefail
cd "$(dirname "$0")"

VERSION=$(node -p "require('./package.json').version")
[ -d node_modules/electron ] || npm install --no-audit --no-fund
# Electron ne télécharge pas toujours son binaire pendant l'installation npm : on s'en assure
[ -x node_modules/electron/dist/electron ] || node node_modules/electron/install.js
[ -f build/icons/512.png ] || ./node_modules/.bin/electron build/make-icon.js

STAGE="dist/deb/quai_${VERSION}_amd64"
rm -rf "$STAGE"
mkdir -p "$STAGE/DEBIAN" "$STAGE/opt/Quai" "$STAGE/usr/bin" "$STAGE/usr/share/applications"

# Runtime Electron, renommé en « quai »
cp -a node_modules/electron/dist/. "$STAGE/opt/Quai/"
mv "$STAGE/opt/Quai/electron" "$STAGE/opt/Quai/quai"
rm -f "$STAGE/opt/Quai/resources/default_app.asar"

# Code de l'application, empaqueté en archive app.asar (rien de modifiable à côté)
APP="$(mktemp -d)"
trap 'rm -rf "$APP"' EXIT
mkdir -p "$APP/build"
cp -a main.js preload.js lib renderer CHANGELOG.md "$APP/"
cp -a build/icons "$APP/build/"
[ -f build/release-signing.pub ] && cp build/release-signing.pub "$APP/build/"
node -e "
  const p = require('./package.json');
  const out = { name: p.name, productName: p.productName, version: p.version, description: p.description, main: p.main, desktopName: p.desktopName };
  require('fs').writeFileSync('$APP/package.json', JSON.stringify(out, null, 2));
"
./node_modules/.bin/asar pack "$APP" "$STAGE/opt/Quai/resources/app.asar"
# Fuses Electron : pas de ELECTRON_RUN_AS_NODE, pas de NODE_OPTIONS, pas de --inspect, uniquement app.asar
node build/fuses.js "$STAGE/opt/Quai/quai"

# Raccourci, icônes, commande « quai »
ln -s /opt/Quai/quai "$STAGE/usr/bin/quai"
for s in 512 256 128 64 48 32; do
  mkdir -p "$STAGE/usr/share/icons/hicolor/${s}x${s}/apps"
  cp "build/icons/$s.png" "$STAGE/usr/share/icons/hicolor/${s}x${s}/apps/quai.png"
done
cat > "$STAGE/usr/share/applications/quai.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Quai
GenericName=Gestionnaire Docker
Comment=Voir et piloter tes conteneurs et projets Docker Compose
Exec=/opt/Quai/quai %U
Icon=quai
Terminal=false
Categories=Development;System;Utility;
Keywords=docker;compose;container;conteneur;
StartupWMClass=quai
StartupNotify=true
EOF

chmod -R u=rwX,go=rX "$STAGE/opt" "$STAGE/usr"
SIZE=$(du -sk "$STAGE/opt" "$STAGE/usr" | awk '{s+=$1} END {print s}')
cat > "$STAGE/DEBIAN/control" <<EOF
Package: quai
Version: ${VERSION}
Section: devel
Priority: optional
Architecture: amd64
Installed-Size: ${SIZE}
Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1, libxss1
Recommends: docker.io | docker-ce, docker-compose-v2 | docker-compose-plugin
Maintainer: Quai <quai@localhost>
Description: Interface graphique pour Docker
 Quai affiche en temps réel les conteneurs, projets Docker Compose,
 images, volumes et réseaux du moteur Docker local, et permet de les
 démarrer, arrêter, inspecter et nettoyer.
EOF

cat > "$STAGE/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
# Le bac à sable de Chromium doit appartenir à root avec le bit setuid
chown root:root /opt/Quai/chrome-sandbox
chmod 4755 /opt/Quai/chrome-sandbox
update-desktop-database -q /usr/share/applications 2>/dev/null || true
gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor 2>/dev/null || true
EOF
cat > "$STAGE/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
update-desktop-database -q /usr/share/applications 2>/dev/null || true
gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor 2>/dev/null || true
EOF
chmod 755 "$STAGE/DEBIAN/postinst" "$STAGE/DEBIAN/postrm"

dpkg-deb --root-owner-group -Zxz --build "$STAGE" "dist/quai_${VERSION}_amd64.deb" >/dev/null
rm -rf dist/deb
echo "✅ dist/quai_${VERSION}_amd64.deb"
echo "   Installe avec : sudo apt install ./dist/quai_${VERSION}_amd64.deb"
