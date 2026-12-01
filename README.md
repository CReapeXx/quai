# Quai

Interface graphique pour Docker sous Linux, dans l'esprit de Docker Desktop.
Quai parle directement au moteur Docker local (`/var/run/docker.sock`) : pas de machine virtuelle, pas de compte obligatoire.

## Fonctionnalités

- Conteneurs groupés par projet Docker Compose, statuts identiques à `docker compose ps`
  (Running, Healthy, Starting, Created, Exited (code), Unhealthy, Down)
- Détection en temps réel via les événements Docker : tout ce qui est lancé (terminal, IDE, autre projet) apparaît aussitôt
- Actions Compose : Up, Stop, Restart, Rebuild, Down, avec la sortie en direct
- Logs par conteneur ou combinés par projet, CPU et mémoire en direct, terminal dans un conteneur
- Images (téléchargement, lancement), volumes, réseaux, espace disque et nettoyage
- Notifications quand un conteneur plante, thème clair et sombre, barre système, démarrage automatique
- Connexion optionnelle : Docker Hub, GitHub (device flow) ou Google (OAuth)

## Installer

```bash
npm install
./build-deb.sh
sudo apt install ./dist/quai_<version>_amd64.deb
```

Quai s'installe dans `/opt/Quai`, apparaît dans le menu des applications et se lance aussi avec la commande `quai`.
Désinstaller : `sudo apt remove quai`.

## Développer

```bash
npm install
npm start
```

L'utilisateur doit pouvoir accéder au socket Docker (être dans le groupe `docker`).
