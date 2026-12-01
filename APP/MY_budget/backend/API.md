# API Smart Budget — contrat et règles de sécurité

## Principes

- **Identité** : uniquement le jeton d'accès (`accessToken`, cookie HttpOnly) vérifié par `middleware/authenticate.js`. Tout `userId` / `user_id` envoyé dans le corps est ignoré (retiré par la validation Zod).
- **Lecture** `GET /…/:userId` : `requireSelf` impose `:userId` = id du jeton (sinon 403, 400 si non numérique). Les requêtes SQL utilisent l'id du jeton.
- **Modification / suppression** `PUT|DELETE /…/:id` : `ownerGuard` vérifie en base le propriétaire (404 inexistant, 403 autre utilisateur, 400 id invalide), puis le SQL filtre aussi par `id AND user_id`.
- **Erreurs** : `{ message, requestId, errors? }` pour toutes les erreurs, y compris les refus d'authentification. 400 validation · 401 non authentifié (ou compte supprimé alors qu'un jeton d'accès est encore valide) · 403 interdit · 404 introuvable · 409 conflit · 413 corps trop gros · 415 encodage non pris en charge · 429 trop de requêtes · 500 erreur interne (message générique, détail uniquement dans les logs, corrélé par `X-Request-Id`).
- **Cache** : toutes les réponses sous `/api` portent `Cache-Control: no-store` (données personnelles et financières).
- **Dates** : les colonnes `DATE` (`transactions.date`, `objectifs.deadline`) sont renvoyées au format `AAAA-MM-JJ`, sans heure ni fuseau. Les horodatages (`created_at`, `updated_at`) restent au format ISO 8601.

## Matrice des routes

| Méthode | Chemin | Auth | Autorisation | Sans session | Utilisateur autorisé |
|---|---|---|---|---|---|
| GET | `/health` | non | — | 200 | 200 |
| GET | `/health/ready` | non | — | 200 / 503 si PostgreSQL KO | idem |
| POST | `/api/auth/register` | non | rate limit auth | 201 / 400 / 409 | — |
| POST | `/api/auth/login` | non | rate limit auth | 200 / 401 (message unique) | — |
| GET | `/api/auth/verify` | oui | jeton | 401 | 200 |
| POST | `/api/auth/refresh` | refresh token | type, compte existant, `token_version` | 401 | 200 + rotation |
| POST | `/api/auth/logout` | non | révoque les refresh tokens si cookie valide | 200 | 200 |
| PUT | `/api/auth/me` | oui | mot de passe actuel exigé pour email/mot de passe | 401 | 200 / 400 / 401 / 409 |
| GET | `/api/auth/export` | oui | données du jeton uniquement | 401 | 200 (JSON en pièce jointe : `user`, `transactions`, `budgets`, `objectifs`, `profile`, `legacyProfile`, `reports`, `notifications` ; tout ou rien) |
| DELETE | `/api/auth/account` | oui | mot de passe exigé | 401 | 200 / 400 / 401 |
| POST | `/api/profile/save` | oui | propriétaire = jeton | 401 | 201 / 400 |
| GET | `/api/profile/:userId` | oui | requireSelf | 401 | 200 / 403 |
| POST | `/api/transactions/add` | oui | propriétaire = jeton | 401 | 201 (+ `alert`) / 400 |
| GET | `/api/transactions/stats/:userId` | oui | requireSelf | 401 | 200 / 403 |
| GET | `/api/transactions/notifications/:userId` | oui | requireSelf | 401 | 200 / 403 |
| GET | `/api/transactions/:userId` | oui | requireSelf | 401 | 200 / 403 |
| PUT | `/api/transactions/:id` | oui | ownerGuard | 401 | 200 / 400 / 403 / 404 |
| DELETE | `/api/transactions/:id` | oui | ownerGuard | 401 | 200 / 403 / 404 |
| GET | `/api/budgets/:userId` | oui | requireSelf | 401 | 200 / 403 |
| POST | `/api/budgets` | oui | propriétaire = jeton | 401 | 201 / 400 / 409 (catégorie déjà budgétée) |
| PUT | `/api/budgets/:id` | oui | ownerGuard | 401 | 200 / 400 / 403 / 404 / 409 |
| DELETE | `/api/budgets/:id` | oui | ownerGuard | 401 | 200 / 403 / 404 |
| GET | `/api/objectifs/:userId` | oui | requireSelf | 401 | 200 / 403 |
| POST | `/api/objectifs` | oui | propriétaire = jeton | 401 | 201 / 400 |
| PUT | `/api/objectifs/:id` | oui | ownerGuard | 401 | 200 / 400 / 403 / 404 |
| DELETE | `/api/objectifs/:id` | oui | ownerGuard | 401 | 200 / 403 / 404 |
| GET | `/api/reports/:userId` | oui | requireSelf | 401 | 200 / 403 |
| POST | `/api/reports` | oui | propriétaire = jeton | 401 | 201 / 400 |
| DELETE | `/api/reports/:id` | oui | ownerGuard | 401 | 200 / 403 / 404 |

Toute autre route ou méthode : 404 JSON. Sous `/api/*` sauf `/api/auth`, l'authentification est vérifiée avant la correspondance : une route inexistante y répond 401 sans session.

Routes **supprimées** (elles étaient déclarées dans `index.js`, publiques et sans filtre) : `GET/POST /api/transactions`, `DELETE /api/transactions/:id` (doublon sans contrôle), `GET/POST /api/reports` (MongoDB), `GET /api/stats`. Aucun consommateur dans le frontend.

## Règles de validation (Zod, `schemas.js`)

- Montants : nombre fini (ou chaîne numérique), au plus 2 décimales, |montant| ≤ 99 999 999,99 (DECIMAL(10,2)).
- Transaction : `name` (1–255), `category` (1–100), `amount` ≠ 0 (négatif = dépense, positif = revenu ; **0 est refusé**, règle métier explicite), `date` optionnelle `AAAA-MM-JJ` valide (défaut : date du jour).
- Budget : `category` (1–100), `limit` > 0 ; une seule enveloppe par catégorie et par utilisateur (409).
- Objectif : `name`, `target` > 0, `current_amount` ≥ 0 (défaut 0), `deadline` optionnelle.
- Rapport : `title` (1–255), `description` ≤ 2000, `type` ∈ monthly|yearly|custom, `data` objet JSON.
- Profil : listes ≤ 20 éléments de ≤ 50 caractères ; `revenusMensuels` (l'ancien nom `revensuMensuels` est encore accepté). Les listes enregistrées par les anciennes versions (texte libre ou littéral de tableau PostgreSQL `{a,b}`) sont relues comme des tableaux.
- Mot de passe (inscription **et** modification) : ≥ 8 caractères, une majuscule, une minuscule, un chiffre, ≤ 128.
- Emails normalisés (trim + minuscules) ; recherche insensible à la casse.

## Jetons et cookies

- Accès : HS256 uniquement, émetteur `smart-budget-api`, claim `typ: "access"`, 15 min, claims `userId`, `email`, `role`.
- Renouvellement : secret distinct, `typ: "refresh"`, `tv` (= `users.token_version`), 7 jours, rotation à chaque appel.
- Révocation : `token_version` est incrémenté à la déconnexion et au changement de mot de passe. Un jeton d'accès déjà émis reste valide jusqu'à son expiration (15 min max).
- Cookies : `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` par défaut en production ; options identiques à la création et à la suppression.
- CSRF : SameSite=Strict + refus (403) des requêtes modifiantes venant d'une `Origin` non autorisée + corps JSON uniquement.

## Configuration (variables d'environnement)

| Variable | Obligatoire | Rôle |
|---|---|---|
| `JWT_SECRET`, `REFRESH_SECRET` | oui (≥ 32 caractères, différents) | le serveur refuse de démarrer sinon |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | oui en production | valeurs de développement sinon |
| `FRONTEND_URL` | non | origines autorisées, séparées par des virgules |
| `TRUST_PROXY` | non | `1` derrière nginx (le port de l'API ne doit pas être public) |
| `COOKIE_SECURE` | non | force la valeur (défaut : `true` en production) |
| `RATE_LIMIT_GLOBAL_MAX` / `RATE_LIMIT_AUTH_MAX` | non | 300 et 20 requêtes / 15 min / IP |

## Schéma et migrations

Au démarrage, `init.sql` est rejoué : il ne contient que des `CREATE … IF NOT EXISTS` et `ALTER … ADD COLUMN IF NOT EXISTS`, plus une recopie non destructive, donc aucune suppression ni réinitialisation. Ajouts : `users.token_version`, `user_profiles.revenus_tranche|nb_enfants|dettes|updated_at`, `objectifs.updated_at|icon`, table `reports` (+ `legacy_mongo_id` unique), index `(user_id, date)` sur les transactions. Recopie : `transactions.name = label` lorsque `name` est vide (lignes écrites par l'ancienne route `POST /api/transactions`) ; `label` est conservé. Le serveur n'écoute qu'une fois la base joignable et le schéma à jour.

Vérifié sur une base créée avec l'ancien schéma (HEAD `61df64c`) et des données héritées : deux passages consécutifs sans erreur.

Reprise des rapports MongoDB : `scripts/import-mongo-reports.js`, procédure dans [MIGRATION-MONGO.md](MIGRATION-MONGO.md).

## Tests

```bash
npm test                      # unitaires (base simulée)
npm run test:coverage
# intégration sur une base PostgreSQL JETABLE dont le nom finit par _test :
DB_HOST=127.0.0.1 DB_PORT=55432 DB_NAME=smart_budget_test DB_USER=smart_user DB_PASSWORD=x npm run test:integration

# base jetable locale (exemple avec PostgreSQL 16 installé par Homebrew) :
initdb -D /tmp/pgtest -U smart_user --auth=trust
pg_ctl -D /tmp/pgtest -o "-p 55432 -c listen_addresses=127.0.0.1" start
createdb -h 127.0.0.1 -p 55432 -U smart_user smart_budget_test
```
