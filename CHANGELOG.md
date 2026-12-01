# Changelog

## 1.6.0

- **Page Statistiques** : CPU et mémoire de chaque conteneur dans le temps (15 min, 1 h, 6 h, 24 h), filtre par projet,
  tuiles de synthèse (CPU de la machine, mémoire, plantages sur 24 h), courbes avec infobulle au survol
  et tableau détaillé (actuel, moyenne, pic). Relevé toutes les 10 s, gardé 24 h **uniquement sur ta machine**.
- **Mini-courbe CPU** (15 dernières minutes) dans la liste des conteneurs.
- **Palette de commandes** (`Ctrl+K`) : aller à une page, un projet, un conteneur, ou lancer une action
  (Up, Stop, Restart, verrouiller, thème, mises à jour…) au clavier. `/` filtre la page affichée.
- **Barre latérale** réorganisée (Docker, Suivi, Projets) et **réductible** en icônes.
- Chargement plus doux (squelettes), navigation au clavier visible, finitions visuelles.

## 1.5.1

- Le badge de version vérifie GitHub à chaque clic : s'il y a une mise à jour, la fenêtre **Mettre à jour** s'ouvre
  (avant, il pouvait n'afficher que « Quoi de neuf » si l'app était ouverte depuis longtemps).
- Quai vérifie les mises à jour toutes les 30 minutes et quand tu reviens sur la fenêtre (au lieu de toutes les 6 h).

## 1.5.0

- **Mises à jour signées** : chaque release est signée (Ed25519) par une clé gardée dans les secrets GitHub.
  Quai et `install.sh` contiennent la clé publique et refusent un paquet non signé ou modifié,
  même si le compte GitHub était compromis.
- **Attestation de provenance** : chaque `.deb` est attesté par GitHub Actions (`gh attestation verify`).
- **Binaire verrouillé** : code empaqueté dans `app.asar` ; mode Node, `NODE_OPTIONS`, `--inspect`
  et débogage à distance bloqués (fuses Electron) ; crochets de test désactivés dans la version installée.
- **Bilan de sécurité** dans la page Système : ce qui est protégé, ce qui ne l'est pas, et quoi faire.
- Tests automatiques de la signature des releases.

## 1.4.1

- **Cadenas toujours visible** en haut : sans code, il propose d'en créer un ; avec un code, il verrouille Quai (`Ctrl+L`).
- **Historique des actions** (page Système et page de chaque projet) : ce que Quai a fait, et ce qui a été fait
  **hors de Quai** (terminal, IDE…) comme un `docker compose down`, avec l'heure et le code de sortie.
- **Ajouter un projet** : choisis le dossier d'un projet Compose pour le piloter depuis Quai, même s'il est arrêté.
- Le bouton **Down** a une icône d'arrêt, pour ne plus le confondre avec un téléchargement.

## 1.4.0

- **Mises à jour dans l'app** : Quai vérifie les nouvelles versions et propose de se mettre à jour en un clic.
  Le paquet est vérifié (SHA-256) puis installé via la fenêtre d'authentification du système, et Quai redémarre tout seul.
- **Version affichée** en haut de la fenêtre, et fenêtre « Quoi de neuf » après chaque mise à jour.
- **Verrou par code** (optionnel) : Quai refuse toute action tant qu'il n'est pas déverrouillé.
  Verrouillage auto à la veille, au verrouillage de l'écran et après inactivité. `Ctrl+L` pour verrouiller.
- **Sécurité renforcée** : appels au moteur réservés à l'interface de Quai, entrées validées, navigation et webviews bloquées,
  permissions web limitées, outils de développement désactivés dans le paquet, config en accès privé.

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
