# Déploiement de la version sécurisée et reprise des rapports MongoDB

Le déploiement (`.github/workflows/deploy.yml`) tourne sur le serveur via un runner
auto-hébergé : il reconstruit les images puis recrée **uniquement** `backend` et `frontend`
avec le fichier `/opt/mysmartbudget/docker-compose.yml` et le `.env` **du serveur**.
Le `docker-compose.yml` du dépôt sert de modèle : il n'est pas utilisé par le déploiement.

Aucune étape ne supprime de données tant que l'étape 5 n'est pas lancée volontairement.

## 1. AVANT de fusionner : configuration du serveur (sinon le site tombe)

Le nouveau backend **refuse de démarrer** si un secret manque ou est faible. Comme le
déploiement a déjà remplacé le conteneur à ce moment-là, le contrôle de santé échoue et
l'API reste indisponible. Vérifier donc `/opt/mysmartbudget/.env` et le service `backend`
de `/opt/mysmartbudget/docker-compose.yml` (voir le modèle `APP/MY_budget/docker-compose.yml`) :

| Variable du service `backend` | Valeur attendue |
|---|---|
| `NODE_ENV` | `production` |
| `JWT_SECRET` | **nouvelle** valeur, `openssl rand -hex 32` (l'ancienne est dans l'historique Git public) |
| `REFRESH_SECRET` | **nouvelle** valeur différente, `openssl rand -hex 32` |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | toutes définies (obligatoires en production) ; `DB_PASSWORD` = mot de passe **actuel** du rôle PostgreSQL |
| `FRONTEND_URL` | `https://smarterbudget.net,https://www.smarterbudget.net` |
| `COOKIE_SECURE` | `true` |
| `TRUST_PROXY` | `1` si un seul reverse proxy (nginx) est devant l'API **et** que le port 5001 n'est pas joignable depuis Internet ; sinon ne pas définir |

Contrôle rapide sur le serveur, sans afficher les valeurs :

```bash
cd /opt/mysmartbudget
docker compose config | grep -E 'JWT_SECRET|REFRESH_SECRET|DB_PASSWORD' | sed 's/:.*/: (définie)/'
chmod 600 .env
```

Après le déploiement : changer le mot de passe PostgreSQL, car l'ancien figure aussi dans
l'historique Git (`ALTER ROLE smart_user PASSWORD '...'`, puis mise à jour de `.env` et
`docker compose up -d backend`). Changer `JWT_SECRET` déconnecte tous les utilisateurs une fois.

## 2. Déployer

Fusion de la PR sur `main`. Au démarrage, le backend attend PostgreSQL, applique `init.sql`
(uniquement `CREATE/ALTER … IF NOT EXISTS` et la recopie non destructive `label` → `name`),
puis écoute. Vérifier :

```bash
docker logs smart-budget-backend --tail 20   # "PostgreSQL connecté, schéma à jour"
curl -s http://127.0.0.1:5001/health/ready   # {"status":"OK"}
```

Le service `mongodb` n'est pas touché par le déploiement : il continue de tourner, ce qui
laisse le temps de faire la reprise ci-dessous.

## 3. Exporter puis simuler l'import (aucune écriture)

Nom du conteneur et identifiants Mongo : voir `docker ps` et le compose du serveur.

```bash
docker exec smart-budget-mongodb mongoexport \
  --username <utilisateur_mongo> --password '<mot_de_passe_mongo>' --authenticationDatabase admin \
  --db smart_budget --collection reports --jsonArray --out /tmp/reports.json
docker cp smart-budget-mongodb:/tmp/reports.json ~/reports-mongo.json
docker exec smart-budget-mongodb rm /tmp/reports.json
chmod 600 ~/reports-mongo.json
```

Ce fichier contient des données personnelles : il ne quitte pas le serveur.
L'export est transmis au script sur l'entrée standard (`-`), sans copie dans le conteneur :

```bash
docker exec -i smart-budget-backend node scripts/import-mongo-reports.js - < ~/reports-mongo.json
```

Le script n'affiche que des compteurs, des identifiants Mongo et des motifs de rejet :

- `userId non numérique` : rapport créé par l'ancienne route sans identifiant valide ;
- `compte inexistant (supprimé) : non importé` : rapport orphelin d'un compte déjà supprimé
  dans PostgreSQL ; il n'est volontairement pas repris (droit à l'effacement).

## 4. Importer et contrôler

```bash
docker exec -i smart-budget-backend node scripts/import-mongo-reports.js - --apply < ~/reports-mongo.json
```

L'import se fait dans une transaction et peut être relancé : `legacy_mongo_id` (index
unique) empêche les doublons (« Déjà importés »). Se connecter ensuite avec un compte qui
avait des rapports, onglet « Rapports ». Les rapports importés sont des lignes ordinaires :
mêmes règles d'accès, présents dans l'export RGPD, supprimés avec le compte.

## 5. Décommissionner MongoDB (action manuelle, irréversible)

Uniquement après validation de l'étape 4 : retirer le service `mongodb` (et `MONGO_URI`,
`depends_on: mongodb`) de `/opt/mysmartbudget/docker-compose.yml`, puis :

```bash
docker stop smart-budget-mongodb && docker rm smart-budget-mongodb
docker volume ls | grep -i mongo          # repérer le volume
docker volume rm <volume_mongodb>          # après une éventuelle sauvegarde
rm ~/reports-mongo.json
```

Tant que ce volume existe, il contient les rapports des comptes supprimés : sa suppression
termine la mise en conformité RGPD.
