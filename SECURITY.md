# Sécurité

## Signaler une faille

Ne publie pas de faille dans une issue publique. Utilise **Security → Report a vulnerability** sur ce dépôt
(signalement privé GitHub). Tu auras une réponse sous quelques jours.

## Ce que Quai protège

- **Accès au moteur Docker** : seule l'interface locale de Quai peut appeler le moteur (vérification de l'expéditeur de chaque appel).
- **Verrou par code** (optionnel) : sans le code, Quai refuse toute action Docker. Le code est dérivé avec scrypt,
  comparé en temps constant, et les essais sont limités (attente croissante après 5 échecs).
  Verrouillage automatique à la mise en veille, au verrouillage de l'écran et après inactivité.
- **Conteneurs verrouillés** : filtrés côté moteur, jamais envoyés à l'interface.
- **Entrées validées** : identifiants, noms de projets, images et ports sont vérifiés avant tout appel à Docker.
- **Fenêtre durcie** : isolation de contexte, sandbox, CSP stricte, pas de navigation ni de webview, permissions web limitées
  aux notifications, outils de développement désactivés dans le paquet.
- **Jeton GitHub** chiffré par le trousseau du système, effacé à la déconnexion ; config en `0600`.
- **Mises à jour signées** : la CI signe la liste `SHA256SUMS` avec une clé Ed25519 gardée dans les secrets GitHub.
  La clé publique est intégrée dans Quai et dans `install.sh` : un paquet non signé, mal signé ou modifié est refusé,
  même si quelqu'un prenait le contrôle du compte GitHub ou d'une release. L'installation passe ensuite par
  la fenêtre d'authentification du système (pkexec).
- **Provenance** : chaque `.deb` a une attestation GitHub Actions :
  `gh attestation verify quai_amd64.deb -R CReapeXx/quai`.
- **Binaire verrouillé** (fuses Electron) : pas de `ELECTRON_RUN_AS_NODE`, pas de `NODE_OPTIONS`, pas de `--inspect`,
  pas de débogage à distance ; seul `resources/app.asar` est chargé.

## Limites (à connaître)

- **Le groupe `docker` équivaut à root.** Si ton utilisateur en fait partie, tout programme lancé par ta session
  peut piloter Docker sans Quai, et donc prendre la main sur la machine. Le verrou de Quai protège l'application,
  pas le moteur. La vraie protection est **Docker rootless** (le moteur tourne sans droits root) :
  https://docs.docker.com/engine/security/rootless/ — Quai fonctionne avec (`DOCKER_SOCKET=$XDG_RUNTIME_DIR/docker.sock`).
- Quai a les mêmes droits que ton utilisateur : il ne protège pas contre un programme malveillant déjà lancé
  sous ton compte (qui pourrait par exemple modifier ta config Quai).
- Le **Bilan de sécurité** (page Système) affiche l'état réel de ta machine.
