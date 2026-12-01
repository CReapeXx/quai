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
- **Mises à jour** : le paquet téléchargé est vérifié avec la somme SHA-256 publiée par la CI avant l'installation,
  qui passe par la fenêtre d'authentification du système (pkexec).

## Limites

Quai a les mêmes droits que ton utilisateur. Quiconque peut utiliser ta session et le groupe `docker`
peut piloter Docker sans Quai. Le verrou protège l'application, pas le moteur Docker lui-même.
