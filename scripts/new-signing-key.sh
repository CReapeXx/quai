#!/usr/bin/env bash
# Crée (ou remplace) la clé de signature des releases de Quai.
#  - la clé privée est envoyée dans les secrets GitHub du dépôt (QUAI_SIGNING_KEY) puis détruite ici ;
#  - la clé publique est écrite dans build/release-signing.pub et dans install.sh.
# À lancer par le mainteneur, depuis la racine du dépôt : ./scripts/new-signing-key.sh
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="${QUAI_REPO:-CReapeXx/quai}"
command -v openssl >/dev/null || { echo "openssl est requis" >&2; exit 1; }
command -v gh >/dev/null || { echo "gh (GitHub CLI) est requis" >&2; exit 1; }

if [ -f build/release-signing.pub ]; then
  echo "⚠  Une clé existe déjà. La remplacer veut dire que les Quai déjà installés"
  echo "   refuseront les prochaines mises à jour (il faudra réinstaller avec install.sh)."
  read -r -p "Remplacer la clé ? (tape REMPLACER) " ok
  [ "$ok" = "REMPLACER" ] || { echo "Annulé."; exit 1; }
fi

TMP="$(mktemp -d)"; chmod 700 "$TMP"
trap 'shred -u "$TMP"/* 2>/dev/null || true; rm -rf "$TMP"' EXIT
umask 077

openssl genpkey -algorithm ed25519 -out "$TMP/release.key" 2>/dev/null
openssl pkey -in "$TMP/release.key" -pubout -out "$TMP/release.pub"

gh secret set QUAI_SIGNING_KEY -R "$REPO" < "$TMP/release.key"
echo "✓ Clé privée enregistrée dans les secrets GitHub de $REPO (QUAI_SIGNING_KEY)."

read -r -p "Garder une sauvegarde CHIFFRÉE de la clé privée (protégée par une phrase de passe) ? (o/N) " bk
if [ "${bk,,}" = "o" ]; then
  OUT="${HOME}/quai-release-key.backup.pem"
  openssl pkey -in "$TMP/release.key" -aes-256-cbc -out "$OUT"
  chmod 600 "$OUT"
  echo "✓ Sauvegarde chiffrée : $OUT (mets-la sur une clé USB ou dans ton gestionnaire de mots de passe)."
fi

umask 022
cp "$TMP/release.pub" build/release-signing.pub
python3 - "$TMP/release.pub" <<'EOF'
import re, sys
pub = open(sys.argv[1]).read().strip()
p = 'install.sh'
s = open(p).read()
s = re.sub(r"(QUAI_PUBKEY=\"\$\(cat <<'PUBKEY'\n)(.*?)(PUBKEY\n\)\")", lambda m: m.group(1) + pub + "\n" + m.group(3), s, flags=re.S)
open(p, 'w').write(s)
EOF
echo "✓ Clé publique écrite dans build/release-signing.pub et install.sh."
echo
echo "Ensuite : commit ces deux fichiers, puis publie une version (les releases seront signées)."
