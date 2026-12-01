# Changelog

## 1.3.1

- Correctif : la construction du paquet télécharge le binaire Electron si npm ne l'a pas fait (release automatique).

## 1.3.0

- Contrôle d'accès : au premier lancement, Quai liste les projets et conteneurs déjà présents et demande lesquels partager.
  Un élément verrouillé est totalement ignoré (listes, logs, stats, actions, nettoyage).
- Bandeau quand un nouveau projet apparaît : le partager ou le verrouiller en un clic. Page **Accès** pour changer d'avis.
- Carte Git pour chaque projet Compose : branche, dernier commit, fichiers modifiés, avance / retard sur le distant.
- Avec un compte GitHub lié : dernier push `(branche) sha`, état de la CI, pull requests ouvertes, lien vers le dépôt.
- Connexion GitHub prête à l'emploi (appli OAuth fournie), jeton chiffré par le trousseau du système.
- Installation en une commande et releases construites automatiquement par GitHub Actions.

## 1.2.0

- Paquet `.deb` installé dans `/opt/Quai`, commande `quai`, entrée dans le menu des applications.
- Détection en temps réel grâce aux événements du moteur Docker.
- Instance unique, icône dans la barre système (optionnelle), démarrage à l'ouverture de session (optionnel).

## 1.1.0

- Statuts identiques à `docker compose ps` (Running, Healthy, Starting, Created, Exited, Unhealthy, Down).
- Page projet Compose avec Up, Stop, Restart, Rebuild et Down, sortie en direct ; logs combinés par service.
- CPU et mémoire en direct, notifications de plantage, thème clair et sombre, nouvelle icône.

## 1.0.0

- Première version : conteneurs, images, volumes, réseaux, système, logs, stats, connexion Docker Hub / GitHub / Google.
