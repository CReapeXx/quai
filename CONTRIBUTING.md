# Contribuer à Quai

Merci de ton aide ! Voici comment ça se passe.

## Avant de commencer

- Pour un bug ou une idée, ouvre d'abord une [issue](https://github.com/CReapeXx/quai/issues/new/choose).
- Pour une faille de sécurité, utilise le [signalement privé](https://github.com/CReapeXx/quai/security/advisories/new), jamais une issue publique.

## Développer

```bash
git clone https://github.com/<toi>/quai.git && cd quai
npm ci
npm start          # lance Quai depuis les sources
npm test           # tests automatiques
npm run build:deb  # construit le paquet .deb
```

Il faut Docker et faire partie du groupe `docker`.

## Proposer une modification

1. Forke le dépôt et crée une branche depuis `main`.
2. Fais des changements ciblés, et ajoute un test dans `test/` quand c'est possible.
3. Vérifie que `npm test` et `./build-deb.sh` passent.
4. Ouvre une pull request en remplissant le modèle.

Chaque PR passe par :
- la CI (**Check** : syntaxe, tests, recherche de secrets, construction du paquet) et **CodeQL** ;
- une relecture et une approbation du mainteneur, obligatoire avant la fusion (fusion en squash).

Pour une première contribution, la CI ne démarre qu'après l'accord du mainteneur.

## Règles

- **Jamais de donnée personnelle** dans le code ou les commits : pas de jeton, pas de chemin `/home/…`, pas d'adresse e-mail.
- Toute entrée venant de l'interface doit être validée côté moteur (`lib/security.js`).
- Un élément verrouillé dans **Accès** ne doit jamais être envoyé à l'interface.
- Les textes de l'interface sont en français.

## Publier une version (mainteneur)

Une seule fois : `./scripts/new-signing-key.sh` crée la clé de signature des releases (clé privée dans les
secrets GitHub, clé publique dans `build/release-signing.pub` et `install.sh`). Commit ces deux fichiers.

1. Mets à jour `version` dans `package.json` et ajoute une section dans `CHANGELOG.md`.
2. Commit, puis `git tag -a vX.Y.Z -m "Quai X.Y.Z" && git push origin main vX.Y.Z`.
3. La CI construit le `.deb`, publie `SHA256SUMS` et sa signature `SHA256SUMS.sig`, ajoute l'attestation de provenance et crée la release. Les utilisateurs reçoivent la mise à jour dans l'app.
