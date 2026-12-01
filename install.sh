#!/usr/bin/env bash
# Installe (ou met à jour) Quai depuis la dernière release GitHub.
# curl -fsSL https://raw.githubusercontent.com/CReapeXx/quai/main/install.sh | bash
set -euo pipefail

REPO="CReapeXx/quai"
BASE="https://github.com/${REPO}/releases/latest/download"

# Clé publique de signature des releases (Ed25519). Remplie par scripts/new-signing-key.sh.
# Si elle est présente, la liste SHA256SUMS doit être signée par la clé privée correspondante.
QUAI_PUBKEY="$(cat <<'PUBKEY'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAEipv32/CjyWZlng2tjeAuL0smjmmId1CQiVVgVmbhMI=
-----END PUBLIC KEY-----
PUBKEY
)"

if [ "$(uname -m)" != "x86_64" ]; then
  echo "Quai n'est disponible que pour x86_64 pour l'instant." >&2; exit 1
fi
if ! command -v apt >/dev/null 2>&1; then
  echo "Ce script vise Debian / Ubuntu / Pop!_OS (apt). Télécharge le .deb sur https://github.com/${REPO}/releases" >&2; exit 1
fi

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
chmod 755 "$TMP"
echo "⬇  Téléchargement de Quai…"
curl -fL --progress-bar -o "$TMP/quai_amd64.deb" "$BASE/quai_amd64.deb"
curl -fsSL -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS"
chmod 644 "$TMP/quai_amd64.deb"

# Vérifie la signature de la liste des sommes (si une clé est intégrée à ce script)
if [ -n "$QUAI_PUBKEY" ]; then
  command -v openssl >/dev/null 2>&1 || { echo "❌ openssl est requis pour vérifier la signature (sudo apt install openssl)." >&2; exit 1; }
  curl -fsSL -o "$TMP/SHA256SUMS.sig" "$BASE/SHA256SUMS.sig" || { echo "❌ Release non signée : installation annulée." >&2; exit 1; }
  printf '%s\n' "$QUAI_PUBKEY" > "$TMP/release.pub"
  if ! openssl pkeyutl -verify -pubin -inkey "$TMP/release.pub" -rawin -in "$TMP/SHA256SUMS" -sigfile "$TMP/SHA256SUMS.sig" >/dev/null 2>&1; then
    echo "❌ Signature de la release invalide : installation annulée." >&2; exit 1
  fi
  echo "   Signature de la release vérifiée ✓"
fi

# Vérifie que le paquet est bien celui publié par la CI du dépôt
echo "🔒 Vérification de l'intégrité…"
if ! (cd "$TMP" && grep ' quai_amd64.deb$' SHA256SUMS | sha256sum -c --status -); then
  echo "❌ Le paquet téléchargé ne correspond pas à la somme SHA-256 publiée. Installation annulée." >&2; exit 1
fi
echo "   Somme SHA-256 vérifiée ✓"

echo "📦 Installation (mot de passe administrateur demandé)…"
sudo apt install -y "$TMP/quai_amd64.deb"

if ! command -v docker >/dev/null 2>&1; then
  echo "⚠  Docker n'est pas installé : sudo apt install docker.io docker-compose-v2"
elif ! id -nG "$USER" | grep -qw docker; then
  echo "⚠  Ajoute-toi au groupe docker pour que Quai voie tes conteneurs :"
  echo "   sudo usermod -aG docker \$USER   (puis reconnecte-toi)"
fi
echo "✅ Quai est installé : cherche « Quai » dans tes applications, ou lance « quai »."
