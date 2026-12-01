<p align="center"><img src="build/icons/128.png" width="96" alt="Quai"></p>

<h1 align="center">Quai</h1>

<p align="center">
  Une interface graphique pour Docker sous Linux, dans l'esprit de Docker Desktop, sans machine virtuelle.<br>
  <a href="https://github.com/CReapeXx/quai/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/CReapeXx/quai"></a>
  <a href="https://github.com/CReapeXx/quai/actions/workflows/check.yml"><img alt="Check" src="https://github.com/CReapeXx/quai/actions/workflows/check.yml/badge.svg"></a>
  <a href="https://github.com/CReapeXx/quai/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://github.com/CReapeXx/quai/actions/workflows/codeql.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="Licence MIT" src="https://img.shields.io/github/license/CReapeXx/quai"></a>
</p>

Quai parle directement au moteur Docker de ta machine (`/var/run/docker.sock`). Tout ce que tu lances, depuis un terminal, ton IDE ou Quai lui-même, apparaît instantanément.

## Installer

Sur Ubuntu, Debian, Pop!_OS et dérivés (x86_64) :

```bash
curl -fsSL https://raw.githubusercontent.com/CReapeXx/quai/main/install.sh | bash
```

Le script vérifie la signature de la release et la somme SHA-256 du paquet avant de l'installer. Une fois installé, Quai se met à jour tout seul depuis l'app. Tu peux aussi télécharger le `.deb` depuis les [releases](https://github.com/CReapeXx/quai/releases/latest) puis lancer `sudo apt install ./quai_amd64.deb`.

Pour vérifier un `.deb` à la main : `gh attestation verify quai_amd64.deb -R CReapeXx/quai`.

Quai s'installe dans `/opt/Quai`, apparaît dans le menu des applications et se lance aussi avec la commande `quai`.
Pour le désinstaller : `sudo apt remove quai`.

**Prérequis** : Docker (`sudo apt install docker.io docker-compose-v2`) et faire partie du groupe `docker` (`sudo usermod -aG docker $USER`, puis se reconnecter).

## Fonctionnalités

**Conteneurs et projets Compose**
- Conteneurs regroupés par projet Compose, avec les mêmes statuts que `docker compose ps` : Running, Healthy, Starting, Created, Exited (code), Unhealthy, et Down pour un projet supprimé
- Détection en temps réel via les événements Docker
- Up, Stop, Restart, Rebuild et Down sur un projet, avec la sortie de `docker compose` en direct
- Logs par conteneur ou combinés par projet, CPU et mémoire en direct, terminal dans un conteneur
- Images (téléchargement, lancement avec ports et variables), volumes, réseaux, espace disque et nettoyage

**Ta machine, tes règles**
- Au premier lancement, Quai liste ce qui existe déjà et te demande quoi partager
- Un projet ou un conteneur **verrouillé** est complètement ignoré : pas de liste, pas de logs, pas d'actions, pas de nettoyage
- Quand un nouveau projet apparaît, un bandeau te propose de le partager ou de le verrouiller

**Git et GitHub**
- Pour chaque projet : branche, dernier commit, fichiers modifiés, avance et retard sur le distant
- Avec ton compte GitHub lié : dernier push `(main) b6e73f2`, état de la CI, pull requests ouvertes, lien vers le dépôt

**Bureau**
- Notifications quand un conteneur plante ou devient « unhealthy »
- Thème clair et sombre, icône dans la barre système et démarrage automatique (optionnels)
- Raccourcis : `Ctrl+K` pour chercher, `Ctrl+1…6` pour les pages, `Ctrl+R` pour actualiser

## Comptes (optionnels)

| Compte | Ce qu'il apporte | Configuration |
|---|---|---|
| GitHub | Dernier push, CI, pull requests | Aucune : clique sur « Continuer avec GitHub » et entre le code affiché |
| Docker Hub | Profil | Aucune |
| Google | Profil | Un ID client OAuth « Application de bureau » à coller dans les Réglages |

Le jeton GitHub est chiffré par le trousseau du système (GNOME Keyring ou KWallet) et effacé à la déconnexion. Quai demande l'accès `repo` pour lire la CI et les pull requests de tes dépôts privés.

## Développer

```bash
git clone https://github.com/CReapeXx/quai.git && cd quai
npm ci
npm start              # lance Quai depuis les sources
npm test               # tests automatiques
npm run build:deb      # construit dist/quai_<version>_amd64.deb
```

Les contributions sont les bienvenues : lis [CONTRIBUTING.md](CONTRIBUTING.md). Pour la sécurité, voir [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
