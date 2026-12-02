// Tests d'intégration contre un vrai PostgreSQL JETABLE.
// Ignorés par défaut ; lancés avec : INTEGRATION_DB=1 DB_NAME=..._test npm run test:integration
// Garde-fou : refuse de tourner si le nom de la base ne se termine pas par "_test".
const request = require('supertest');
const { listenLocal, closeServer } = require('./helpers/server');

const enabled = process.env.INTEGRATION_DB === '1';
const safeDb = /_test$/.test(process.env.DB_NAME || '');
const describeIf = enabled && safeDb ? describe : describe.skip;

describeIf('Intégration PostgreSQL (base jetable)', () => {
  let app;
  let db;
  let runMigrations;
  let close;
  const A = { email: 'alice@example.test', password: 'Password1', name: 'Alice' };
  const B = { email: 'bob@example.test', password: 'Password2', name: 'Bob' };
  let agentA;
  let agentB;
  let idA;
  let idB;

  const count = async (table, userId) =>
    Number((await db.one(`SELECT COUNT(*)::int AS n FROM ${table} WHERE user_id = $1`, [userId])).n);

  beforeAll(async () => {
    ({ db, runMigrations, close } = require('../db'));
    // Serveur lié à 127.0.0.1 (voir helpers/server.js) : cette base de test écoute
    // elle-même sur un port de la plage éphémère.
    app = await listenLocal(require('../app'));
    await runMigrations();
    await runMigrations(); // idempotence : un second passage ne doit pas échouer
    await db.none('TRUNCATE notifications, transactions, budgets, objectifs, user_profiles, profiles, reports, users RESTART IDENTITY CASCADE');
    agentA = request.agent(app);
    agentB = request.agent(app);
  });

  afterAll(async () => {
    await closeServer(app);
    await close();
  });

  // Régression de l'incident du 01/12/2026 : la base de production avait été créée
  // par une version plus ancienne du schéma (pas de transactions.label, pas de
  // created_at...) et init.sql échouait au démarrage (42703). Le test reconstruit un
  // tel schéma dans un schéma PostgreSQL temporaire, applique init.sql deux fois,
  // puis annule tout (transaction) : la base de test reste intacte.
  test('migration : init.sql passe sur un ancien schéma de production, sans perte de données', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const initSql = fs.readFileSync(path.join(__dirname, '..', 'init.sql'), 'utf8');
    const ROLLBACK = new Error('rollback volontaire');
    let result;

    await db.tx(async (t) => {
      await t.none('CREATE SCHEMA ancien_schema; SET LOCAL search_path TO ancien_schema');
      await t.none(`
        CREATE TABLE users (id SERIAL PRIMARY KEY, email VARCHAR(255) UNIQUE, password VARCHAR(255), name VARCHAR(255));
        CREATE TABLE transactions (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE,
          amount DECIMAL(10,2) NOT NULL, category VARCHAR(255), name VARCHAR(255), date DATE DEFAULT CURRENT_DATE);
        CREATE TABLE budgets (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE,
          category VARCHAR(255) NOT NULL, "limit" DECIMAL(10,2) NOT NULL);
        CREATE TABLE user_profiles (id SERIAL PRIMARY KEY, user_id INT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          profile_type VARCHAR(50), revenus_mensuels DECIMAL(10,2));
        CREATE TABLE objectifs (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE,
          name VARCHAR(255) NOT NULL, target DECIMAL(10,2) NOT NULL);
        INSERT INTO users (email, password, name) VALUES ('ancien@example.test', 'x', 'Ancien');
        INSERT INTO transactions (user_id, amount, category, name) VALUES (1, -9.99, 'Loisirs', 'Cinéma');
        INSERT INTO budgets (user_id, category, "limit") VALUES (1, 'Loisirs', 50);`);

      await t.none(initSql);
      await t.none(initSql); // idempotence sur ce schéma aussi

      const columns = await t.map(
        "SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'ancien_schema'",
        [], (r) => r.c
      );
      result = {
        columns,
        transaction: await t.one('SELECT name, amount, label FROM transactions'),
        budget: await t.one('SELECT category, "limit" FROM budgets'),
      };
      throw ROLLBACK;
    }).catch((err) => { if (err !== ROLLBACK) throw err; });

    expect(result.columns).toEqual(expect.arrayContaining([
      'transactions.label', 'transactions.created_at', 'budgets.created_at', 'objectifs.created_at',
      'user_profiles.objectifs_epargne', 'users.token_version', 'reports.legacy_mongo_id',
    ]));
    expect(result.transaction).toEqual({ name: 'Cinéma', amount: '-9.99', label: null });
    expect(result.budget).toEqual({ category: 'Loisirs', limit: '50.00' });
    const leftover = await db.oneOrNone("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'ancien_schema'");
    expect(leftover).toBeNull();
  });

  test('inscription de deux utilisateurs, doublon refusé', async () => {
    const ra = await agentA.post('/api/auth/register').send(A);
    const rb = await agentB.post('/api/auth/register').send(B);
    expect(ra.status).toBe(201);
    expect(rb.status).toBe(201);
    idA = ra.body.user.id;
    idB = rb.body.user.id;
    expect((await request(app).post('/api/auth/register').send({ ...A, email: 'ALICE@example.test' })).status).toBe(409);
    const stored = await db.one('SELECT password FROM users WHERE id = $1', [idA]);
    expect(stored.password).toMatch(/^\$2[aby]\$/);
  });

  test('connexion : email inconnu et mauvais mot de passe indiscernables', async () => {
    const unknown = await request(app).post('/api/auth/login').send({ email: 'x@example.test', password: 'Password1' });
    const wrong = await request(app).post('/api/auth/login').send({ email: A.email, password: 'Wrong1234' });
    expect([unknown.status, wrong.status]).toEqual([401, 401]);
    expect(unknown.body.message).toBe(wrong.body.message);
  });

  let txA;
  test('A crée une transaction ; le userId du corps est ignoré', async () => {
    const res = await agentA.post('/api/transactions/add')
      .send({ name: 'Café', category: 'Sorties', amount: -3.8, userId: idB, user_id: idB });
    expect(res.status).toBe(201);
    txA = res.body.transaction;
    expect(txA.user_id).toBe(idA);
    expect(txA.amount).toBe('-3.80'); // DECIMAL exact
    expect(txA.date).toMatch(/^\d{4}-\d{2}-\d{2}$/); // DATE sans fuseau
    expect(await count('transactions', idB)).toBe(0);
  });

  test('dates : renvoyées telles que saisies (AAAA-MM-JJ), sans décalage de fuseau', async () => {
    const res = await agentA.post('/api/transactions/add')
      .send({ name: 'Loyer', category: 'Logement', amount: -500, date: '2026-03-01' });
    expect(res.body.transaction.date).toBe('2026-03-01');
    const goal = await agentA.post('/api/objectifs').send({ name: 'Voyage', target: 900, deadline: '2026-12-31' });
    expect(goal.body.deadline).toBe('2026-12-31');
    const edited = await agentA.put(`/api/transactions/${res.body.transaction.id}`)
      .send({ name: 'Loyer', category: 'Logement', amount: -500, date: res.body.transaction.date });
    expect(edited.body.date).toBe('2026-03-01');
    await agentA.delete(`/api/transactions/${res.body.transaction.id}`);
    await agentA.delete(`/api/objectifs/${goal.body.id}`);
  });

  test('migration : une ancienne transaction (label seul) reçoit un name', async () => {
    const legacy = await db.one('INSERT INTO transactions (user_id, label, amount) VALUES ($1, $2, $3) RETURNING id', [idA, 'Ancien libellé', -1]);
    await runMigrations();
    const row = await db.one('SELECT name, label FROM transactions WHERE id = $1', [legacy.id]);
    expect(row).toEqual({ name: 'Ancien libellé', label: 'Ancien libellé' });
    await db.none('DELETE FROM transactions WHERE id = $1', [legacy.id]);
  });

  test('B ne peut ni lire, ni modifier, ni supprimer les données de A', async () => {
    expect((await agentB.get(`/api/transactions/${idA}`)).status).toBe(403);
    expect((await agentB.get(`/api/transactions/stats/${idA}`)).status).toBe(403);
    expect((await agentB.put(`/api/transactions/${txA.id}`).send({ name: 'pirate', category: 'x', amount: -1 })).status).toBe(403);
    expect((await agentB.delete(`/api/transactions/${txA.id}`)).status).toBe(403);
    const still = await db.one('SELECT name FROM transactions WHERE id = $1', [txA.id]);
    expect(still.name).toBe('Café');
    const list = await agentB.get(`/api/transactions/${idB}`);
    expect(list.body).toEqual([]);
  });

  test('sans session : 401 ; anciennes routes publiques absentes', async () => {
    expect((await request(app).get(`/api/transactions/${idA}`)).status).toBe(401);
    const old = await request(app).get('/api/transactions');
    expect(old.status).toBe(401); // l'authentification du routeur passe avant la correspondance
    expect((await agentA.get('/api/transactions')).status).toBe(404);
    expect(JSON.stringify(old.body)).not.toContain('Café');
  });

  test('budgets : LEFT JOIN (catégorie sans dépense à 0) et alertes 70/90/100 %, une fois par seuil', async () => {
    expect((await agentA.post('/api/budgets').send({ category: 'Sorties', limit: 80 })).status).toBe(201);
    expect((await agentA.post('/api/budgets').send({ category: 'Transport', limit: 60 })).status).toBe(201);
    expect((await agentA.post('/api/budgets').send({ category: 'sorties', limit: 10 })).status).toBe(409);

    const budgets = (await agentA.get(`/api/budgets/${idA}`)).body;
    const transport = budgets.find((b) => b.category === 'Transport');
    expect(Number(transport.spent)).toBe(0);

    const r70 = await agentA.post('/api/transactions/add').send({ name: 'Resto', category: 'Sorties', amount: -55 });
    expect(r70.body.alert).toMatchObject({ threshold: '70' });
    const again = await agentA.post('/api/transactions/add').send({ name: 'Snack', category: 'Sorties', amount: -1 });
    expect(again.body.alert).toBeNull();
    const r100 = await agentA.post('/api/transactions/add').send({ name: 'Concert', category: 'Sorties', amount: -30 });
    expect(r100.body.alert).toMatchObject({ threshold: '100' });

    const notifs = (await agentA.get(`/api/transactions/notifications/${idA}`)).body;
    expect(notifs.map((n) => n.type).sort()).toEqual(['100', '70']);
    expect((await agentB.get(`/api/transactions/notifications/${idA}`)).status).toBe(403);
  });

  test('profil : le questionnaire (tranche + listes) est enregistré puis relu à l\'identique', async () => {
    const answers = {
      userId: idB, profileType: 'etudiant', situationFamiliale: 'seul', nbEnfants: 0,
      revensuMensuels: '500-1500', dettes: ['pret_etudiant'], objectifsEpargne: ['vacances'], categoriesPrioritaires: ['alimentation'],
    };
    expect((await agentA.post('/api/profile/save').send(answers)).status).toBe(201);
    const res = await agentA.get(`/api/profile/${idA}`);
    expect(res.body.exists).toBe(true);
    expect(res.body.profile).toMatchObject({
      profileType: 'etudiant', revenusMensuels: '500-1500', dettes: ['pret_etudiant'], objectifsEpargne: ['vacances'],
    });
    expect((await agentB.get(`/api/profile/${idB}`)).body.exists).toBe(false);
  });

  test('objectifs et rapports : propriété vérifiée', async () => {
    const goal = await agentA.post('/api/objectifs').send({ name: 'Vacances', target: 500, deadline: '' });
    expect(goal.status).toBe(201);
    expect((await agentB.put(`/api/objectifs/${goal.body.id}`).send({ name: 'x', target: 1 })).status).toBe(403);
    const report = await agentA.post('/api/reports').send({ title: 'Bilan', data: { total: 88.8 } });
    expect(report.status).toBe(201);
    expect(report.body.data).toEqual({ total: 88.8 });
    expect((await agentB.delete(`/api/reports/${report.body.id}`)).status).toBe(403);
    expect((await agentA.get(`/api/reports/${idA}`)).body).toHaveLength(1);
  });

  test('export RGPD : uniquement les données de A, sans hash', async () => {
    await agentB.post('/api/transactions/add').send({ name: 'Bus', category: 'Transport', amount: -2 });
    const res = await agentA.get('/api/auth/export');
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(A.email);
    expect(res.body.transactions.every((t) => !('user_id' in t))).toBe(true);
    expect(res.body.transactions.map((t) => t.name)).not.toContain('Bus');
    expect(res.body.notifications.length).toBe(2);
    expect(JSON.stringify(res.body)).not.toMatch(/\$2[aby]\$/);
  });

  test('refresh : rotation, puis révocation à la déconnexion', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send(B);
    const refreshCookie = (await db.one('SELECT token_version FROM users WHERE id = $1', [idB])).token_version;
    expect(refreshCookie).toBe(0);
    expect((await agent.post('/api/auth/refresh')).status).toBe(200);

    // On garde l'ancien refresh token pour tenter une réutilisation après logout.
    const saved = agent.jar.getCookie('refreshToken', { path: '/', domain: '127.0.0.1', secure: false, script: false });
    expect((await agent.post('/api/auth/logout')).status).toBe(200);
    const replay = await request(app).post('/api/auth/refresh').set('Cookie', [`refreshToken=${saved.value}`]);
    expect(replay.status).toBe(401);
  });

  test('changement de mot de passe : mot de passe actuel exigé, ancienne session révoquée', async () => {
    const other = request.agent(app);
    await other.post('/api/auth/login').send(A);
    expect((await agentA.put('/api/auth/me').send({ password: 'NewPassword1' })).status).toBe(400);
    expect((await agentA.put('/api/auth/me').send({ password: 'NewPassword1', currentPassword: 'bad' })).status).toBe(401);
    expect((await agentA.put('/api/auth/me').send({ password: 'NewPassword1', currentPassword: A.password })).status).toBe(200);
    expect((await other.post('/api/auth/refresh')).status).toBe(401); // autre session révoquée
    expect((await agentA.post('/api/auth/refresh')).status).toBe(200); // session courante conservée
    A.password = 'NewPassword1';
  });

  test('reprise MongoDB : import réel, rejouable, rapport visible par son seul propriétaire', async () => {
    const { parseExport, importReports } = require('../lib/legacyReports');
    const exportText = [
      { _id: { $oid: '65f1c0ffee00000000000001' }, userId: String(idA), title: 'Bilan importé', type: 'monthly', data: { stats: { solde: 1 } }, createdAt: { $date: '2026-01-31T09:00:00Z' } },
      { _id: { $oid: '65f1c0ffee00000000000002' }, userId: '999999', title: 'Compte supprimé', createdAt: { $date: '2026-01-31T09:00:00Z' } },
    ].map((d) => JSON.stringify(d)).join('\n');

    const dry = await importReports(db, parseExport(exportText));
    expect(dry).toMatchObject({ total: 2, importable: 1, inserted: 0 });
    expect(await count('reports', idA)).toBe(1);

    const first = await importReports(db, parseExport(exportText), { apply: true });
    const second = await importReports(db, parseExport(exportText), { apply: true });
    expect([first.inserted, second.inserted, second.alreadyImported]).toEqual([1, 0, 1]);

    const list = (await agentA.get(`/api/reports/${idA}`)).body;
    const imported = list.find((r) => r.title === 'Bilan importé');
    expect(imported.data).toEqual({ stats: { solde: 1 } });
    expect(imported).not.toHaveProperty('legacy_mongo_id');
    expect((await agentB.delete(`/api/reports/${imported.id}`)).status).toBe(403);
  });

  test('suppression du compte A : réauthentification, tout est effacé, B intact', async () => {
    expect((await agentA.delete('/api/auth/account').send({ password: 'Wrong1234' })).status).toBe(401);
    const res = await agentA.delete('/api/auth/account').send({ password: A.password });
    expect(res.status).toBe(200);
    for (const table of ['transactions', 'budgets', 'objectifs', 'user_profiles', 'reports', 'notifications']) {
      expect(await count(table, idA)).toBe(0);
    }
    expect(await db.oneOrNone('SELECT id FROM users WHERE id = $1', [idA])).toBeNull();
    expect(await count('transactions', idB)).toBe(1);
    expect((await agentA.post('/api/auth/refresh')).status).toBe(401);
  });
});
