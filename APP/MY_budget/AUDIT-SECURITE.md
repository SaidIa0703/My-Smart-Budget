# Audit de sécurité de l'API Smart Budget — rapport de remédiation

- **Date** : 1er décembre 2026 (mis à jour le 2 décembre 2026 : mise en production, incident de déploiement, section G)
- **Référence** : `origin/main` (`5a4d7c4`) ; backend identique à `61df64c`
- **Livraison** : PR #80 (remédiation), PR #81 (correctif de migration), PR de suivi (session expirée, test de régression, ce rapport)
- **Périmètre** : backend Express (`APP/MY_budget/backend`), contrat avec le frontend Next.js, dépendances, configuration de déploiement
- **Hors périmètre** : tests sur des données de production. Tous les tests utilisent des données synthétiques sur des bases jetables ; la version déployée a seulement été vérifiée par des requêtes sans session, qui ne lisent aucune donnée.

Documents liés : [backend/API.md](backend/API.md) (contrat et matrice des routes),
[backend/MIGRATION-MONGO.md](backend/MIGRATION-MONGO.md) (procédure de déploiement, à suivre avant la fusion).

---

## F. Résumé

**État initial.**

- `index.js` redéclarait, sans authentification, des routes déjà présentes dans les routeurs :
  - `GET /api/transactions` renvoyait les transactions de **tous** les utilisateurs ;
  - `DELETE /api/transactions/:id` supprimait n'importe quelle transaction ;
  - `POST /api/transactions` créait des transactions avec `user_id || 1` ;
  - `GET /api/stats` agrégeait les montants de tous les comptes.
- Les routes `/:userId` faisaient confiance à l'identifiant de l'URL (IDOR).
- La suppression d'un rapport se faisait sans contrôle de propriété.
- Les secrets JWT avaient des valeurs de repli publiques.
- `GET /api/reports` répondait 500.
- Les messages SQL étaient renvoyés au client.
- Les données entrantes n'étaient pas validées.

**Corrections.**

- Un seul routeur par ressource. Toutes les routes privées passent par `authenticate`. L'identité vient uniquement du jeton.
- Contrôle de propriété en base (`ownerGuard`) et requêtes SQL filtrées par `id AND user_id`.
- Validation centralisée (Zod) et erreurs normalisées.
- Configuration centralisée, avec refus de démarrer si un secret est absent ou faible.
- Rapports déplacés dans PostgreSQL (une seule base), avec un script de reprise des rapports MongoDB.

L'audit a aussi relevé et corrigé des points hors du périmètre annoncé :

- `next@15.5.4` exposait une **exécution de code à distance non authentifiée** ;
- trois dépendances frontend parasites ;
- une XSS dans l'export PDF ;
- un décalage de date d'un jour ;
- des données héritées mal relues.

**Tests.**

- 243 tests unitaires et 15 tests d'intégration réussis (PostgreSQL 16.14 réel, jetable), 0 échec, en local et dans la CI GitHub.
- Couverture (unitaires + intégration) : 97,6 % des instructions, 99,8 % des lignes ; 94,5 % sur le nouveau code selon SonarCloud.
- Quality Gate SonarCloud de la PR #80 validé : fiabilité A, sécurité A, maintenabilité A, 0 % de duplication.
- Migrations rejouées sur une base créée avec l'ancien schéma.
- Démarrage réel vérifié (refus, disponibilité, arrêt propre).
- Build de production du frontend réussi.

**Mise en production (1er décembre 2026).** La version corrigée est en production depuis 18 h 58 : `/api/auth/verify` répond 401 en JSON avec `requestId` et `Cache-Control: no-store`, l'ancienne route publique `/api/stats` répond 404. Le premier déploiement (PR #80) a provoqué environ 17 minutes d'indisponibilité de l'API, sans perte de données : la migration ne tenait pas compte de l'ancien schéma de la base de production. Correctif : PR #81. Analyse complète : **section G**.

**Restant (section E).** Actions manuelles sur le serveur :

- changer le mot de passe PostgreSQL, présent dans l'historique Git ;
- régler `TRUST_PROXY` selon le tunnel Cloudflare ;
- reprendre les rapports MongoDB, puis supprimer le volume MongoDB.

**Niveau de confiance.**

- **Élevé** pour le contrôle d'accès, l'authentification, la validation et la gestion d'erreurs : chaque règle est couverte par des tests unitaires **et** par des tests sur une vraie base.
- **Moyen** pour le déploiement : la configuration du serveur (`/opt/mysmartbudget`) et le schéma réel de la base de production ne sont pas visibles depuis le dépôt. C'est ce qui a causé l'incident de la section G.

---

## A. Rapport des problèmes

Statuts : **Corrigé** · **Partiel** (le code est corrigé, une action manuelle reste à faire) · **Accepté** (risque résiduel documenté).

### Problèmes signalés (n° 1 à 25)

| ID | Gravité | Fichier / fonction | Problème et risque | Correction appliquée | Tests | Statut |
|---|---|---|---|---|---|---|
| P01 | Critique | `index.js` (routes inline) | Routes déclarées à la fois dans `index.js` et dans les routeurs : le gestionnaire exécuté dépend de l'ordre ; les contrôles des routeurs étaient contournés. | `index.js` = démarrage ; `app.js` = configuration et montage uniquement ; un routeur par ressource ; routes inline supprimées (aucun consommateur frontend, vérifié). | `routes.test.js` « Anciennes routes dupliquées », « Correspondance des chemins » | Corrigé |
| P02 | Critique | `GET /api/transactions` (`index.js`) | `SELECT * FROM transactions` sans authentification ni filtre : toutes les transactions de tous les comptes. | Route supprimée ; `router.use(authenticate)` sur tout le routeur ; SQL filtré par `req.user.userId`. Sans session : 401 ; avec session : 404 (pas de liste globale). | `routes.test.js` (401/404, aucune requête SQL) ; `integration.test.js` « sans session : 401 ; anciennes routes publiques absentes » | Corrigé |
| P03 | Critique | `GET /api/{transactions,budgets,objectifs,profile,reports}/:userId`, `/stats/:userId`, `/notifications/:userId` | IDOR/BOLA : l'identifiant de l'URL suffisait pour lire les données d'un autre compte. | `authenticate`, puis `requireSelf` : 400 si l'identifiant n'est pas numérique, 403 s'il diffère de celui du jeton. Le SQL utilise **toujours** l'identifiant du jeton. Le paramètre est conservé pour la compatibilité du frontend. | `authorization.test.js` (A lit ses données / A ne lit pas celles de B, pour chaque ressource) ; `integration.test.js` | Corrigé |
| P04 | Critique | `POST /transactions/add`, `/transactions`, `/budgets`, `/objectifs`, `/profile/save`, `/reports` | Le propriétaire venait du corps de la requête (`userId`, `user_id`), avec un repli `user_id \|\| 1`. | Propriétaire = jeton. Zod retire les champs inconnus (`userId`, `user_id`, `role`, `id`). Repli supprimé. Requêtes paramétrées. | `authorization.test.js` « A ne peut pas créer au nom de B » ; `integration.test.js` « le userId du corps est ignoré » | Corrigé |
| P05 | Critique | `DELETE /api/transactions/:id` (`index.js`) | Suppression par identifiant sans authentification ni contrôle de propriété. | Doublon supprimé ; route unique : `authenticate` → `ownerGuard` (400 / 404 / 403) → `DELETE … WHERE id AND user_id`. | `authorization.test.js` (suppression autorisée, ressource de B refusée, inexistante → 404, identifiant invalide → 400) ; `routes.test.js` | Corrigé |
| P06 | Critique | `routes/reports.js` `DELETE /:id` | `Report.findByIdAndDelete` sans authentification ni propriétaire. | Rapports dans PostgreSQL (`user_id INT`, clé étrangère vers `users`) ; même chaîne `authenticate` → `ownerGuard` → `DELETE … AND user_id`. Propriétaire harmonisé (l'ancien `userId` Mongo était une chaîne). | `authorization.test.js` (reports) ; `integration.test.js` « objectifs et rapports », « reprise MongoDB » | Corrigé |
| P07 | Critique | `middleware/authenticate.js`, `routes/auth.js` | Secrets de repli publics (`your-secret-key-change-in-prod`…), définis en deux endroits. | `config.js` central. `JWT_SECRET` et `REFRESH_SECRET` obligatoires, de 32 caractères minimum, différents l'un de l'autre, valeurs publiques connues refusées. Algorithme imposé (HS256), émetteur, expiration et claim `typ` vérifiés. Aucun secret journalisé. | `config.test.js` ; `auth.test.js` « Jetons d'accès » (absent, malformé, expiré, mauvais secret, `alg: none`, refresh utilisé comme accès, sans `typ`) ; démarrage réel refusé (code 1) | Partiel : les anciens secrets restent dans l'historique Git et doivent être remplacés sur le serveur (E2, E3) |
| P08 | Élevée | `POST /api/auth/refresh` | Seule la signature était vérifiée ; le nouveau jeton perdait `email` et `role`. | Vérifie `typ: refresh`, `userId`, `tv` = `users.token_version` (révocation) et l'existence du compte. Rotation des deux jetons avec les mêmes claims qu'à la connexion. Cookies effacés si le jeton est invalide. | `auth.test.js` (renouvellement, cookie absent, malformé, expiré, jeton d'accès présenté, compte supprimé, jeton révoqué) ; `integration.test.js` « refresh : rotation, puis révocation » | Corrigé (limite E6) |
| P09 | Élevée | `routes/auth.js` (cookies, logout, account) ; `app.js` (CORS) | La suppression de compte effaçait un cookie `token` inexistant ; les options des cookies n'étaient pas partagées ; les origines CORS étaient libres. | `COOKIE_OPTS` uniques (`HttpOnly`, `Secure` en production, `SameSite=Strict`, `Path=/`). La déconnexion efface `accessToken` et `refreshToken` et révoque les refresh tokens. CORS limité à `FRONTEND_URL`. Une requête modifiante venant d'une `Origin` inconnue reçoit 403 (CSRF). Le frontend envoie `credentials: 'include'` partout. | `auth.test.js` (attributs des cookies, logout, account) ; `routes.test.js` « CORS, CSRF » | Corrigé |
| P10 | Élevée | `index.js` `GET /api/reports` | 500 `Cannot read properties of undefined (reading 'find')`. Cause établie en lisant `models/Report.js` : `module.exports = model(…)` (CommonJS), donc `require('./models/Report').default` vaut `undefined`. Le routeur n'ayant pas de `GET /`, la requête retombait sur ce gestionnaire. Les logs de production n'étaient pas accessibles ; le message observé correspond exactement à cette cause. | Route supprimée ; modèle Mongoose retiré ; rapports dans PostgreSQL ; erreurs génériques. | `routes.test.js` ; `validation.test.js` « Rapports » ; `integration.test.js` | Corrigé |
| P11 | Élevée | `db.js`, `index.js` | Connexions lancées sans attente ; le serveur écoutait même si la base était absente ; promesses non gérées. | `waitForDatabase` (10 tentatives espacées de 3 s), migrations idempotentes, **écoute uniquement si la base est prête**, `unhandledRejection` traité, arrêt propre sur SIGTERM/SIGINT, erreur d'écoute gérée. MongoDB supprimé. | `routes.test.js` « Santé » ; manuel : base indisponible → 10 tentatives, aucun port ouvert, code 1 ; démarrage normal ; SIGTERM → code 0 | Corrigé |
| P12 | Élevée | toutes les routes | `res.status(500).json({ error: err.message })` exposait le SQL. | Gestionnaire d'erreurs unique : `{ message, requestId }` ; détail technique (code et message, jamais les paramètres) uniquement dans les logs ; `X-Request-Id` ; 404 et erreurs du parseur en JSON. | `routes.test.js` « Gestion des erreurs » (base indisponible, erreur inattendue, JSON malformé, 413, 415, clé étrangère, format homogène) | Corrigé |
| P13 | Élevée | `schemas.js`, `middleware/validate.js` | `req.body` inséré directement ; `!amount` rejetait 0 par accident ; dates non validées. | Zod : montants finis, 2 décimales, \|x\| ≤ 99 999 999,99. **0 refusé explicitement** (règle métier documentée). Dates `AAAA-MM-JJ` réelles, longueurs maximales, listes de 20 éléments au plus, champs inconnus retirés. | `validation.test.js` (champs absents, mauvais types, dates invalides, montants limites, chaînes numériques) | Corrigé |
| P14 | Moyenne | `routes/auth.js`, `login/page.tsx`, `maquette.tsx` | 8 caractères + majuscule, minuscule et chiffre à l'inscription, mais 6 caractères à la modification. | Politique unique (`schemas.password`) pour l'inscription et la modification ; le frontend affiche et applique la même règle. La connexion reste permissive pour les comptes existants. bcrypt ; le hash n'est jamais renvoyé. | `auth.test.js` « même politique… (6 caractères refusés) », « jamais de hash » ; `integration.test.js` (hash bcrypt) | Corrigé |
| P15 | Moyenne | `POST /api/auth/login`, `/register` | Connexion : 404 si l'email est inconnu, 401 si le mot de passe est faux. | Toujours 401 avec un message unique, et comparaison bcrypt factice pour un temps de réponse constant. Le frontend n'affiche plus « Identifiant inconnu ». | `auth.test.js` « anti-énumération » ; `integration.test.js` | Corrigé (connexion) / Accepté (inscription : 409, voir E7) |
| P16 | Moyenne | `app.js`, `routes/auth.js`, `config.js` | Limites non adaptées ; `trust proxy` absent derrière nginx. | Global : 300 requêtes / 15 min / IP (configurable). Inscription et connexion : 20 / 15 min. Renouvellement : 60 / 15 min. 429 en JSON. Sondes `/health` exclues. `TRUST_PROXY` explicite ; port de l'API lié à `127.0.0.1` dans le modèle Compose. | `auth.test.js` « Rate limiting » (limite à 3, puis 429) | Corrigé (à vérifier sur le serveur, voir E9) |
| P17 | Moyenne | `GET /api/auth/export` | Périmètre et sérialisation à vérifier. | Uniquement l'identifiant du jeton ; aucun hash ; rapports lus dans PostgreSQL ; table héritée `profiles` ajoutée (`legacyProfile`) ; tout ou rien ; `Content-Disposition` et `Cache-Control: no-store`. | `auth.test.js` export (8 requêtes, toutes filtrées) ; `integration.test.js` « export RGPD » | Corrigé |
| P18 | Élevée | `DELETE /api/auth/account` | Suppression PostgreSQL puis MongoDB, avec l'erreur Mongo ignorée : des rapports pouvaient survivre au compte. | Toutes les données sont dans PostgreSQL : **une transaction** sur 8 tables (avec, en plus, `ON DELETE CASCADE`). Réauthentification par mot de passe. Cookies réels effacés. En cas d'échec : 500 et cookies conservés. Rapports Mongo orphelins non repris. | `auth.test.js` (mot de passe absent ou faux, suppression complète, échec en base) ; `integration.test.js` « suppression du compte A » (toutes ses tables vidées, B intact) | Partiel : le volume MongoDB existant doit être supprimé (E4) |
| P19 | Moyenne | `PUT /api/auth/me` | Email ou mot de passe modifiable sans réauthentification. | `currentPassword` obligatoire pour l'email ou le mot de passe. Unicité de l'email insensible à la casse (409). Un changement de mot de passe révoque les autres sessions ; la session courante reçoit de nouveaux jetons. | `auth.test.js` « PUT /api/auth/me » (6 cas) ; `integration.test.js` « changement de mot de passe » | Corrigé |
| P20 | Moyenne | `transactions`, `user_profiles`, questionnaire | Libellé tantôt `name`, tantôt `label` ; faute de frappe `revensuMensuels` ; listes et tranche impossibles à stocker. | Contrat unique `name/category/amount/date`. Migration non destructive `label` → `name`. `revenusMensuels` (ancien nom accepté). Colonnes `revenus_tranche`, `nb_enfants`, `dettes` ajoutées. DTO du profil. **DATE renvoyée en `AAAA-MM-JJ`.** | `validation.test.js` « Profil » ; `legacy.test.js` ; `integration.test.js` « dates », « migration » | Corrigé |
| P21 | Faible | `routes/transactions.js` | `/stats/:userId` et `/notifications/:userId` risquaient d'être captés par `/:userId`. | Routes spécifiques déclarées avant la route générique. | `routes.test.js` « /stats/:userId est traité par le gestionnaire de statistiques », « /notifications… » | Corrigé |
| P22 | Faible | ensemble | Inventaire des routes et des méthodes. | Matrice complète (section C et `API.md`). Comparée à tous les appels du frontend (`maquette.tsx`, `login`, `questionnaire`, `budgets`) : tous présents. Route inconnue → 404 JSON. PATCH → 404 (401 sans session sous les préfixes privés). | `routes.test.js` (23 routes privées → 401, route inexistante, PATCH) | Corrigé (pas d'OpenAPI, voir E10) |
| P23 | Faible | `/health` | 200 même sans base. | `/health` = processus vivant ; `/health/ready` = base joignable (503 sans détail). `HEALTHCHECK` Docker sur `/ready`. Le serveur n'écoute qu'une fois la base prête. | `routes.test.js` « Santé » (3 tests) | Corrigé |
| P24 | Moyenne | `__tests__/` | Tests insuffisants. | 258 tests : authentification, autorisation avec deux utilisateurs, validation, routes, erreurs, CORS, configuration, démarrage, accès base, données héritées, intégration sur une vraie base. | section D | Corrigé |
| P25 | Moyenne | `app.js` | Helmet et CORS avec credentials. | Helmet conservé (CSP, HSTS…), `x-powered-by` désactivé, liste blanche CORS, OPTIONS → 204, aucun en-tête CORS pour une origine inconnue. | `routes.test.js` « CORS, CSRF et en-têtes » (5 tests) | Corrigé |

### Problèmes trouvés pendant l'audit

| ID | Gravité | Fichier | Problème et risque | Correction | Vérification | Statut |
|---|---|---|---|---|---|---|
| N01 | **Critique** | `frontend/package.json` | `next@15.5.4` : exécution de code à distance non authentifiée via React Flight (GHSA-9qr9-h5gf-34mp) et une trentaine d'autres avis (contournement de middleware, SSRF, DoS, empoisonnement de cache). | `next` et `eslint-config-next` 15.5.29 (même branche, sans changement majeur). | `npm audit --omit=dev` : plus aucun avis critique sur `next` ; `tsc` et `next build` OK | Corrigé (postcss résiduel, E8) |
| N02 | Moyenne | `frontend/package.json` | Dépendances `git` (bibliothèque de 2011), `brew` et `tailwind` (≠ `tailwindcss`) installées par erreur, jamais importées : surface d'attaque inutile. | Désinstallées. | recherche d'imports vide ; build OK | Corrigé |
| N03 | Moyenne | `maquette.tsx` `generatePDFHtml` | Libellés de transaction, catégories, nom et titre insérés sans échappement dans une fenêtre de même origine (`document.write`) : XSS stockée. | `escapeHtml` sur toutes les chaînes. | `tsc`, build | Corrigé |
| N04 | Moyenne | `db.js`, `maquette.tsx` | `pg` convertissait les DATE en `Date` JS à minuit local : hors UTC, « 2026-12-01 » devenait « 2026-11-30T23:00Z ». L'édition reculait la date d'un jour ; l'échéance d'un objectif, refusée par `<input type="date">`, **était effacée** à l'enregistrement. | DATE renvoyée en texte `AAAA-MM-JJ` ; affichage `fmtDate` sans conversion de fuseau. | `integration.test.js` « dates » ; base héritée | Corrigé |
| N05 | Moyenne | `init.sql`, `lib/profile.js` | Données héritées : transactions avec `label` seul (affichées sans libellé) ; profils au format `{a,b}` relus comme `["{a,b}"]`. | Recopie `label` → `name` au démarrage ; `parseList` reconnaît le littéral PostgreSQL. | `legacy.test.js` ; `integration.test.js` « migration » | Corrigé |
| N06 | Élevée | passage MongoDB → PostgreSQL | Sans reprise, les rapports existants devenaient invisibles et ceux des comptes supprimés restaient dans le volume Mongo (RGPD). | `scripts/import-mongo-reports.js` : lecture d'un fichier `mongoexport`, simulation par défaut, `--apply` transactionnel et rejouable (`legacy_mongo_id`), comptes supprimés exclus, aucune donnée affichée. | `legacy.test.js` (22 tests) ; `integration.test.js` « reprise MongoDB » ; exécution du script sur une base héritée (simulation, import, réimport = 0) | Partiel : exécution manuelle sur le serveur (E4) |
| N07 | Élevée | `deploy.yml` + serveur | Le déploiement recrée le backend avec le `.env` **du serveur**. Sans `REFRESH_SECRET` ni `JWT_SECRET` fort, le nouveau backend refuse de démarrer : **le site tombe**. | Procédure (étape 1 de `MIGRATION-MONGO.md`), modèles `.env.example` et Compose annotés. | démarrage réel sans secret : code 1 et message explicite | Action manuelle avant fusion (E2) |
| N08 | Faible | `routes/auth.js` export | Table héritée `profiles` purgée à la suppression du compte, mais absente de l'export. | Ajoutée (`legacyProfile`). | `auth.test.js` | Corrigé |
| N09 | Faible | `app.js` | Réponses financières sans directive de cache. | `Cache-Control: no-store` sous `/api`. | `routes.test.js` | Corrigé |
| N10 | Faible | `app.js` | Charset non pris en charge → 500 ; jeton encore valide après suppression du compte → 500 (clé étrangère). | 415 / 401 génériques. `authenticate` passe par le gestionnaire central (`requestId`). | `routes.test.js` (3 tests) | Corrigé |
| N11 | Faible | `index.js`, `backend/.env` | `dotenv` déclaré mais jamais chargé. Le `backend/.env` local contient l'**ancien secret public** et pas de `REFRESH_SECRET`. | `dotenv` chargé en développement. `backend/.env.example`. Erreur de configuration claire (nom de variable, jamais la valeur). | démarrage réel : message « valeur par défaut publique » | Corrigé (`.env` local à régénérer, E5) |
| N12 | Faible | `__tests__/` | Tests instables sous macOS : supertest écoute sur `::` et se connecte à `127.0.0.1` ; un autre service local (PostgreSQL, JVM…) sur le même port éphémère reçoit la requête (`Parse Error`, ou blocage de plus de 10 min). | Serveur de test lié à `127.0.0.1` (`helpers/server.js`). | avant : environ 1 échec sur 10 ; après : 30/30 | Corrigé |
| N13 | Moyenne | `backend/package-lock.json` | `cross-spawn` critique (outillage de développement), `glob`/`minimatch` (jest), `qs` (Express). | `npm audit fix` (non cassant). | `npm ci` OK ; tests OK | Corrigé (`qs` résiduel, E8) |
| N14 | Faible | `questionnaire.tsx` | URL de repli sans `/api`. | Corrigée. | `tsc` | Corrigé |
| N15 | Moyenne | `app.js`, `dockerfile`, `maquette.tsx` | Relevés par SonarCloud sur la PR : injection de fausses lignes de log (S5145) ; `npm ci` exécutant les scripts des dépendances (S6505) ; 14 promesses non gérées, `parseFloat` global, `autoFocus` sur 5 formulaires (fiabilité C). | Log sur une seule ligne ; `npm ci --ignore-scripts` (aucune dépendance de production n'a de script ni de module natif, vérifié) ; `void` sur les rafraîchissements ; `Number.parseFloat` ; `Modal` avec `role="dialog"` et focus sur le premier champ à l'ouverture. | `routes.test.js` (journal) ; Quality Gate A/A/A | Corrigé (modale non testée dans un navigateur) |
| N16 | Moyenne | `sonar-project.properties`, CI | Le code de test était compté comme code de production ; les tests d'intégration n'entraient pas dans la couverture ; démarrage (`index.js`), `db.js` et script d'import non testés automatiquement. | Code de test exclu des sources ; intégration dans le passage de couverture ; `index.js` et script à dépendances injectées et testés ; `db.test.js`. Le frontend, sans outillage de test, est exclu du **calcul de couverture** uniquement (il reste analysé). | `index.test.js`, `db.test.js`, `importScript.test.js` | Corrigé (tests frontend : TECH-05) |
| N17 | Élevée | `backend/init.sql` | La migration supposait le schéma du dernier `init.sql` ; la base de production venait d'une version plus ancienne (pas de `transactions.label`, entre autres). Au démarrage : PostgreSQL `42703`, backend arrêté, **API indisponible environ 17 min** (section G). | PR #81 : chaque colonne utilisée par l'API est garantie (`ADD COLUMN IF NOT EXISTS`, sans `NOT NULL`, rien supprimé ni converti) avant la recopie `label` → `name` ; un échec de migration journalise la colonne en cause. Test de régression sur un ancien schéma. | `integration.test.js` « migration : init.sql passe sur un ancien schéma » (échoue avec l'`init.sql` de l'incident, passe avec le correctif) ; `index.test.js` | Corrigé |
| N18 | Moyenne | `frontend/src/app/maquette.tsx` | Session expirée ou révoquée (secret changé au déploiement, déconnexion ailleurs) : le tableau de bord restait affiché, vide, sans renvoi vers la connexion. Impossible d'ajouter quoi que ce soit, ce qui faisait croire à une **perte de données**. | `src/lib/apiFetch.ts` : si le renouvellement de session échoue, données locales effacées et renvoi vers `/login`. Un 401 métier sur une session valide (mot de passe actuel incorrect) ne déconnecte pas. | banc d'essai sur le code réel transpilé : 8/8 ; `tsc` ; `next build` | Corrigé (non testé dans un navigateur) |

---

## B. Fichiers modifiés (par rapport à `origin/main`)

### Backend

| Fichier | Raison | Principales corrections | Impact frontend |
|---|---|---|---|
| `backend/index.js` | Point d'entrée | Plus aucune route ; `dotenv` en développement ; écoute après la base ; arrêt propre ; erreurs de démarrage claires ; dépendances injectées (testé) | aucun |
| `backend/app.js` (nouveau) | Configuration Express testable | Helmet, CORS, CSRF, `X-Request-Id`, rate limiting, `no-store`, montage unique des routeurs, 404 et erreurs JSON | aucun |
| `backend/config.js` (nouveau) | Configuration centrale | Secrets obligatoires et forts, base obligatoire en production, cookies, proxy, limites | aucun |
| `backend/db.js` | Connexion | Plus de MongoDB ; ping ; attente de la base ; migrations ; DATE en texte ; fermeture | les dates deviennent `AAAA-MM-JJ` (adapté) |
| `backend/init.sql` | Schéma | `token_version`, colonnes du profil, table `reports` (+ `legacy_mongo_id`), index `(user_id, date)`, recopie `label` → `name` | aucun |
| `backend/middleware/authenticate.js` | Identité | Vérification complète du jeton ; erreurs centralisées | aucun |
| `backend/middleware/{requireSelf,ownerGuard,validate}.js` (nouveaux) | Autorisation et validation | IDOR, propriété en base, Zod | aucun |
| `backend/lib/{errors,tokens,profile,legacyReports}.js` (nouveaux) | Logique partagée | Erreurs HTTP, jetons et cookies, DTO du profil, reprise Mongo | aucun |
| `backend/schemas.js` (nouveau) | Contrat d'entrée | Toutes les règles de validation | messages 400 lisibles |
| `backend/routes/*.js` | Routes | Authentification, propriété, validation, SQL filtré, export et suppression RGPD | le frontend n'envoie plus `userId` (adapté) |
| `backend/models/Report.js`, `APP/MY_budget/db.js` | Supprimés | Modèle Mongoose et ancien `db.js` racine inutilisés | rapports : `id` / `created_at` au lieu de `_id` / `createdAt` (adapté) |
| `backend/scripts/import-mongo-reports.js` (nouveau) | Reprise des données | CLI de simulation et d'import | aucun |
| `backend/package.json`, `package-lock.json` | Dépendances | − `mongoose`, + `zod` ; scripts de test ; `npm audit fix` | aucun |
| `backend/dockerfile`, `backend/.dockerignore` | Image | Node 22, `npm ci --omit=dev --ignore-scripts`, utilisateur non root, `HEALTHCHECK /ready`, tests et `.env` exclus | aucun |
| `backend/.env.example` (nouveau) | Développement local | Clés attendues, sans valeur | aucun |
| `backend/__tests__/*` | Tests | 10 suites ; les 4 anciennes suites (ancien modèle) sont remplacées | aucun |
| `backend/API.md`, `backend/MIGRATION-MONGO.md` (nouveaux) | Documentation | Contrat, matrice, procédure de déploiement | aucun |

### Frontend et infrastructure

| Fichier | Raison | Principales corrections | Impact frontend |
|---|---|---|---|
| `frontend/src/app/maquette.tsx` | Contrat d'API | `credentials: 'include'` partout ; `apiFetch` (renouvellement automatique sur 401) ; plus de `userId` ; mot de passe actuel demandé ; déconnexion côté serveur ; `escapeHtml` ; `fmtDate` ; promesses gérées ; `Modal` accessible | comportement identique pour l'utilisateur ; la modification d'email ou de mot de passe demande le mot de passe actuel |
| `frontend/src/lib/apiFetch.ts` (nouveau) | Session | Requêtes avec cookies, renouvellement unique sur 401, renvoi vers `/login` si la session est invalide | une session expirée renvoie vers la connexion |
| `frontend/src/app/login/page.tsx` | Énumération, politique | Message 401 unique ; règle du mot de passe à l'inscription | — |
| `frontend/src/app/questionnaire.tsx` | Contrat | `revenusMensuels` ; plus de `userId` ; URL de repli | — |
| `frontend/src/app/privacy/page.tsx` | Exactitude | Plus de mention de MongoDB | — |
| `frontend/package.json`, `package-lock.json` | Sécurité | `next` 15.5.29 ; − `git`, `brew`, `tailwind` | rebuild |
| `docker-compose.yml` (racine et `APP/MY_budget`), `APP/MY_budget/.env.example` | Modèles | Secrets via `.env` obligatoires, ports liés à `127.0.0.1`, plus de MongoDB, annotés « modèle » | — |
| `.github/workflows/sonarcloud.yml`, `sonar-project.properties` | CI | Service PostgreSQL jetable ; tests unitaires et d'intégration dans le même passage de couverture ; Node 22 (comme l'image Docker) ; code de test hors des sources ; frontend hors du calcul de couverture | — |
| `APP/MY_budget/.gitignore` | Hygiène | `!.env.example`, `backend/coverage/` | — |
| `README.md` | Exactitude | Stack : PostgreSQL seul | — |
| `APP/MY_budget/AUDIT-SECURITE.md` | Livrable | Ce rapport | — |

---

## C. Matrice des routes

Toutes les routes privées répondent **401** sans session (`routes.test.js` « Routes privées sans session », 23 cas). Fichiers de test : `auth` = `auth.test.js`, `authz` = `authorization.test.js`, `val` = `validation.test.js`, `rt` = `routes.test.js`, `int` = `integration.test.js`.

| Méthode | Chemin complet | Routeur | Auth | Règle d'autorisation | Sans session | Utilisateur autorisé | Tests |
|---|---|---|---|---|---|---|---|
| GET | `/health` | app.js | non | — | 200 | 200 | rt |
| GET | `/health/ready` | app.js | non | — | 200, ou 503 si la base est KO | idem | rt |
| GET | `/` | app.js | non | — | 200 | 200 | — |
| POST | `/api/auth/register` | auth.js | non | limite 20 / 15 min | 201 / 400 / 409 | — | auth, int |
| POST | `/api/auth/login` | auth.js | non | limite 20 / 15 min | 200 / 400 / 401 (message unique) | — | auth, int |
| GET | `/api/auth/verify` | auth.js | oui | jeton valide | 401 | 200 | auth |
| POST | `/api/auth/refresh` | auth.js | refresh token | type, compte existant, `token_version` | 401 | 200 + rotation | auth, int |
| POST | `/api/auth/logout` | auth.js | non | révoque si le cookie est valide | 200 | 200 | auth, int |
| PUT | `/api/auth/me` | auth.js | oui | mot de passe actuel exigé pour l'email ou le mot de passe | 401 | 200 / 400 / 401 / 409 | auth, int |
| GET | `/api/auth/export` | auth.js | oui | identifiant du jeton uniquement | 401 | 200 (pièce jointe JSON) | auth, int |
| DELETE | `/api/auth/account` | auth.js | oui | mot de passe exigé | 401 | 200 / 400 / 401 | auth, int |
| POST | `/api/profile/save` | profile.js | oui | propriétaire = jeton | 401 | 201 / 400 | authz, val, int |
| GET | `/api/profile/:userId` | profile.js | oui | requireSelf | 401 | 200 / 400 / 403 | authz, int |
| POST | `/api/transactions/add` | transactions.js | oui | propriétaire = jeton | 401 | 201 (+ `alert`) / 400 | authz, val, int |
| GET | `/api/transactions/stats/:userId` | transactions.js | oui | requireSelf | 401 | 200 / 403 | rt, authz, int |
| GET | `/api/transactions/notifications/:userId` | transactions.js | oui | requireSelf | 401 | 200 / 403 | rt, authz, int |
| GET | `/api/transactions/:userId` | transactions.js | oui | requireSelf | 401 | 200 / 400 / 403 | rt, authz, int |
| PUT | `/api/transactions/:id` | transactions.js | oui | ownerGuard + `WHERE id AND user_id` | 401 | 200 / 400 / 403 / 404 | authz, val, int |
| DELETE | `/api/transactions/:id` | transactions.js | oui | ownerGuard + `WHERE id AND user_id` | 401 | 200 / 400 / 403 / 404 | rt, authz, int |
| GET | `/api/budgets/:userId` | budgets.js | oui | requireSelf | 401 | 200 / 403 | authz, int |
| POST | `/api/budgets` | budgets.js | oui | propriétaire = jeton | 401 | 201 / 400 / 409 | authz, val, int |
| PUT | `/api/budgets/:id` | budgets.js | oui | ownerGuard | 401 | 200 / 400 / 403 / 404 / 409 | authz |
| DELETE | `/api/budgets/:id` | budgets.js | oui | ownerGuard | 401 | 200 / 403 / 404 | authz, rt |
| GET | `/api/objectifs/:userId` | objectifs.js | oui | requireSelf | 401 | 200 / 403 | authz |
| POST | `/api/objectifs` | objectifs.js | oui | propriétaire = jeton | 401 | 201 / 400 | authz, val, int |
| PUT | `/api/objectifs/:id` | objectifs.js | oui | ownerGuard | 401 | 200 / 400 / 403 / 404 | authz, int |
| DELETE | `/api/objectifs/:id` | objectifs.js | oui | ownerGuard | 401 | 200 / 403 / 404 | authz |
| GET | `/api/reports/:userId` | reports.js | oui | requireSelf | 401 | 200 / 403 | authz, int |
| POST | `/api/reports` | reports.js | oui | propriétaire = jeton | 401 | 201 / 400 | authz, val, int |
| DELETE | `/api/reports/:id` | reports.js | oui | ownerGuard | 401 | 200 / 403 / 404 | authz, int |
| * | toute autre route | app.js | — | — | 404 JSON (401 sous un préfixe privé) | 404 JSON | rt |

**Routes supprimées**, toutes publiques en production : `GET` et `POST /api/transactions`, `DELETE /api/transactions/:id` (doublon), `GET` et `POST /api/reports` (Mongo), `GET /api/stats`. Aucun appel du frontend ne les utilisait.

---

## D. Résultats des tests

| Commande | Résultat |
|---|---|
| `npx jest` (×30, délai max 45 s, avant les suites `index`, `db`, `importScript`) | 30/30 exécutions réussies |
| `npx jest` (suites unitaires actuelles) | **243 réussis, 0 échec**, 15 ignorés (intégration) |
| `INTEGRATION_DB=1 … npx jest --coverage` (PostgreSQL 16.14 jetable, base `smart_budget_test`) | **258/258 réussis** ; instructions 97,58 % · branches 85,79 % · fonctions 97,56 % · lignes 99,83 % |
| Base créée avec le `init.sql` d'origine et des données héritées synthétiques, puis nouveau `runMigrations` ×2 | aucune erreur ; connexion avec un email en casse mixte, ancien profil relu, `label` → `name`, dates `AAAA-MM-JJ`, export OK |
| `node scripts/import-mongo-reports.js` sur cette base (sans `--apply`, `--apply`, `--apply`, entrée standard) | simulation : 0 écriture ; import : 1 ; réimport : 0 (« déjà importés : 1 ») ; 2 rejets attendus |
| `node index.js` sans secret / avec l'ancien secret public | code 1, message explicite, aucune valeur affichée |
| `node index.js` avec une base indisponible | 10 tentatives (28 s), aucun port ouvert, code 1 |
| `node index.js` normal, puis `curl` | `/health/ready` 200 ; route privée 401 avec `no-store`, CSP, HSTS ; SIGTERM → code 0 |
| CI GitHub Actions sur la PR #80 (`sonarcloud.yml`, Node 22, PostgreSQL 16 en service), commit `378f6e5` | **258/258 réussis** ; « SonarQube Scan » réussi (jeton renouvelé) |
| Quality Gate SonarCloud de la PR #80 | **OK** : fiabilité A, sécurité A, maintenabilité A, couverture du nouveau code 94,5 % (≥ 80 %), duplication 0 %, hotspots revus 100 % |
| `node index.js` et `node scripts/import-mongo-reports.js` après la refonte testable | démarrage, `/health/ready` 200, SIGTERM → 0 ; script : simulation OK, sans argument → code 2 |
| Ancien schéma reconstitué (sans `transactions.label`, sans `created_at`…) : `init.sql` déployé par #80, puis celui de #81 | #80 : `column "label" does not exist` (l'erreur de production) ; #81 : deux passages OK avec le code réel du backend, puis connexion, transactions, alerte, objectifs, profil, rapports, export, suppression OK |
| `INTEGRATION_DB=1 … integration.test.js` avec le test de régression | **16/16** ; le même test échoue avec l'`init.sql` de l'incident (`column "label" does not exist`) |
| Banc d'essai de `src/lib/apiFetch.ts` (code réel transpilé, `fetch` simulé) | **8/8** : rejeu après renouvellement, renvoi vers la connexion si le renouvellement échoue ou si l'API est injoignable, pas de déconnexion sur un 401 métier ni sur un 502, un seul renouvellement pour des requêtes simultanées |
| Production après le déploiement de #81 (`curl` sans session, aucune donnée lue) | `/api/auth/verify` → 401 JSON avec `requestId` et `no-store` ; `/api/stats` → 404 ; site → 200 |
| `npm ci --omit=dev --dry-run` (backend) | lockfile cohérent |
| `node --check` sur tous les fichiers JS du backend | OK |
| `npx tsc --noEmit` (frontend) | 0 erreur |
| `next build` (frontend) | build réussi, 11 pages |
| `npm audit --omit=dev` | backend : 1 avis modéré (`qs`, E8) · frontend : 1 élevé et 1 modéré (`postcss` embarqué par Next, E8), **0 critique** |

**Non exécuté**

- Tout test contre la production : volontairement.
- Lint du frontend : la configuration ESLint du dossier parent `APP/MY_budget` échoue à se charger. C'est antérieur à cet audit et cela ne bloque pas le build.
- Build des images Docker.
- Tests navigateur de bout en bout : aucun outillage (ticket TECH-05). En particulier, le focus de la nouvelle `Modal` n'a pas été vérifié dans un navigateur (build et typage seulement).

**Dépendances externes pour l'intégration** : un PostgreSQL ≥ 14 jetable dont le nom de base se termine par `_test` (garde-fou dans le test). En CI, le workflow `sonarcloud.yml` fournit ce service et exécute les tests d'intégration dans le même passage que la couverture, à chaque PR.

**Incident de test** : avant le correctif N12, environ 1 exécution sur 10 échouait (`Parse Error`) ou bloquait. La cause (conflit de port avec des services locaux) a été établie et corrigée ; aucun échec sur les 30 exécutions suivantes.

---

## E. Points restant à traiter

| # | Point | Cause du blocage | Risque résiduel | Action | Où |
|---|---|---|---|---|---|
| E1 | ~~La production reste vulnérable tant que la PR n'est pas déployée~~ **Résolu le 1er décembre 2026, 18 h 58** | — | — | version corrigée en production (PR #80 et #81) | — |
| E2 | ~~Secrets du serveur~~ **Résolu** | — | — | le backend de production charge sa configuration sans erreur : `JWT_SECRET` et `REFRESH_SECRET` sont présents et conformes | — |
| E3 | Secrets présents dans l'historique Git public (ancien `JWT_SECRET`, mots de passe des bases) | historique public | jetons forgeables si l'ancien secret est encore utilisé | changer `JWT_SECRET` (E2) et le mot de passe PostgreSQL ; ne pas réécrire l'historique (inutile une fois les valeurs changées) | serveur |
| E4 | Rapports MongoDB et volume | données de production, opération manuelle | rapports invisibles tant qu'ils ne sont pas importés ; données de comptes supprimés tant que le volume existe | `MIGRATION-MONGO.md` §3 à 5 | serveur |
| E5 | `backend/.env` local | fichier non versionné | développement local bloqué (refus voulu) | régénérer à partir de `backend/.env.example` | poste de développement |
| E6 | Révocation immédiate | jetons d'accès sans état | un jeton d'accès reste valide 15 min au plus après une déconnexion ou un changement de mot de passe ; un refresh token déjà remplacé reste utilisable jusqu'à la déconnexion | si nécessaire : `tv` dans le jeton d'accès, vérifié à chaque requête (une requête SQL en plus) et/ou `jti` à usage unique pour le refresh (ticket AUTH-02) | `lib/tokens.js` |
| E7 | Énumération à l'inscription | besoin fonctionnel (« email déjà utilisé ») | existence d'un compte déductible, limitée à 20 essais / 15 min / IP | accepté ; alternative : confirmation par email | `routes/auth.js` |
| E8 | `postcss@8.4.31` (Next 15) et `qs@6.14` (Express 4) | correctifs disponibles seulement dans Next 16 et Express 5 | faible : `postcss` ne traite que le CSS du projet au build ; l'API n'appelle pas `qs.stringify` | planifier Next 16 et Express 5 | `package.json` |
| E9 | `TRUST_PROXY` sur le serveur | le site passe par un tunnel Cloudflare ; la cible du tunnel pour `/api` n'est pas connue | si la valeur est fausse, tous les visiteurs partagent la même adresse (`127.0.0.1`) : 20 tentatives de connexion par 15 min pour tout le site | tunnel → `localhost:5001` : `TRUST_PROXY=1` ; tunnel → nginx → 5001 : `TRUST_PROXY=2` | Cloudflare Zero Trust (Public Hostname), compose du serveur |
| E10 | Spécification OpenAPI | non produite (matrice Markdown à la place) | aucun | ticket DOC-01 si Swagger est souhaité | `API.md` |
| E11 | Lint du frontend | configuration ESLint du dossier parent cassée (antérieur) | aucun en exécution | corriger `APP/MY_budget/eslint.config.mjs` ou ajouter une configuration propre au frontend | frontend |
| E12 | Tickets #55 (BUG-02) et #58 (SEC-03) fermés, mais correctifs absents de `main` | leurs correctifs (`middleware/ownership.js`, contrôleurs) n'existent que sur `develop` ; la PR #68 `develop` → `main` est ouverte et en retard de 103 commits | `main`, déployée en production, restait vulnérable alors que les tickets indiquaient le contraire | ne pas fusionner #68 telle quelle (conflits massifs, architecture concurrente) ; la présente PR remplace ces correctifs sur `main` | GitHub |
| E13 | ~~Analyse SonarCloud en échec~~ **Résolu le 1er décembre 2026** | `SONAR_TOKEN` refusé (HTTP 403) depuis le 1er octobre 2026 | — | jeton régénéré et secret mis à jour ; scan et Quality Gate au vert | — |
| E14 | Commit local non poussé `61df64c` | contient `OSINT.md` (export OCR de *Dracula*, 22 000 lignes, hors sujet) et le dossier coverage | publication involontaire si poussé | non inclus dans la PR ; à supprimer localement (`git reset --soft HEAD~1`) ou à conserver hors dépôt | dépôt local |
| E15 | Déploiement sans retour arrière automatique | `deploy.yml` remplace le conteneur avant le contrôle de santé | une version qui ne démarre pas coupe l'API jusqu'au correctif suivant (incident de la section G) | conserver l'image précédente (`:previous`) et la redémarrer automatiquement si le contrôle de santé échoue ; avant tout changement de schéma, tester `init.sql` sur un `pg_dump --schema-only` de la production | `.github/workflows/deploy.yml` |
| E16 | Exécution de workflows sur le serveur depuis des PR de forks | runner auto-hébergé sur un dépôt public | **Réduit le 1er décembre 2026** : approbation exigée pour tous les contributeurs externes (`all_external_contributors`) | idéalement, dépôt privé, ou runner réservé au workflow de déploiement | GitHub, paramètres Actions |

---

## G. Incident de mise en production du 1er décembre 2026

**Résumé.** Le premier déploiement de la remédiation (PR #80) a rendu l'API indisponible pendant environ 17 minutes. Aucune donnée n'a été perdue ni modifiée.

**Chronologie (heure de Paris)**

| Heure | Événement |
|---|---|
| 18 h 38 | Fusion de la PR #80 ; démarrage du déploiement |
| 18 h 41 | Conteneurs `backend` et `frontend` recréés ; le nouveau backend s'arrête au démarrage (migration en échec, code PostgreSQL `42703`) et redémarre en boucle ; l'API répond 502 |
| 18 h 42 | Contrôle de santé du déploiement en échec ; les logs indiquent `42703` |
| 18 h 42 – 18 h 55 | Cause reproduite en local : sur un ancien schéma, l'`init.sql` de #80 échoue sur `column "label" does not exist` ; correctif et tests (PR #81) |
| 18 h 55 | Fusion de la PR #81 |
| 18 h 58 | Déploiement réussi, contrôle de santé OK ; API rétablie |

**Impact.**

- Le site restait affiché, mais la connexion et l'enregistrement échouaient (« Erreur serveur ») et les listes étaient vides.
- Après le rétablissement, les sessions ouvertes avant le changement de `JWT_SECRET` n'étaient plus valides. Sans reconnexion, le tableau de bord restait vide : cela faisait croire à une perte de données (corrigé, N18).

**Intégrité des données.** PostgreSQL exécute un fichier de plusieurs instructions envoyé en une seule requête comme une transaction implicite. Chaque tentative de migration a donc été entièrement annulée. Le conteneur PostgreSQL et son volume n'ont pas été touchés par le déploiement : seuls `backend` et `frontend` sont recréés.

**Cause racine.**

- Les migrations avaient été testées sur une base créée avec le dernier `init.sql` du dépôt.
- Or la base de production avait été créée par une version plus ancienne. L'ancien backend n'exécutait jamais `init.sql`, ce qui explique les écarts accumulés.
- La recopie `UPDATE transactions SET name = label …` supposait une colonne `label` absente en production.

**Facteurs aggravants.**

- Le schéma réel de production n'était pas disponible pour les tests.
- `deploy.yml` remplace le conteneur avant le contrôle de santé, sans retour arrière automatique (E15).

**Mesures prises.**

1. PR #81 : `init.sql` garantit chaque colonne utilisée par l'API avant toute recopie ; un échec de migration journalise la colonne en cause.
2. Test d'intégration de régression : il reconstruit un ancien schéma dans un schéma PostgreSQL temporaire et y applique `init.sql`. Il échoue avec la version de l'incident et passe avec le correctif. Il s'exécute dans la CI à chaque PR.
3. Frontend : une session invalide renvoie vers la connexion (N18).

**Mesures recommandées.** Retour arrière automatique dans `deploy.yml`. Avant toute modification du schéma, test de `init.sql` sur un `pg_dump --schema-only` de la base de production (E15).
