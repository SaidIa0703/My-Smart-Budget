jest.mock('../db', () => require('./helpers/mockDb'));

const request = require('supertest');
const bcrypt = require('bcryptjs');
const { db, resetDb } = require('../db');
const { startServer, listenLocal, closeServer } = require('./helpers/server');
const app = startServer(require('../app')); // http.Server lié à 127.0.0.1
const { verifyAccessToken } = require('../lib/tokens');
const { USER_A, accessCookie, refreshCookie, signRaw, cookieNames, findCookie } = require('./helpers/auth');

const ACCESS_SECRET = process.env.JWT_SECRET;
const REFRESH_SECRET = process.env.REFRESH_SECRET;
const PASSWORD = 'Password1';
let hashed;

beforeAll(async () => { hashed = await bcrypt.hash(PASSWORD, 4); });
beforeEach(() => resetDb());

const dbUser = (overrides = {}) => ({ ...USER_A, name: 'Alice', password: hashed, ...overrides });

describe('POST /api/auth/register', () => {
  test('inscription valide : 201, deux cookies HttpOnly SameSite=Strict, mot de passe haché', async () => {
    db.oneOrNone.mockResolvedValue(null);
    db.one.mockResolvedValue({ id: 1, email: 'alice@example.test', name: 'Alice', role: 'user', token_version: 0 });

    const res = await request(app).post('/api/auth/register')
      .send({ email: 'Alice@Example.test ', password: PASSWORD, name: 'Alice', role: 'admin', userId: 99 });

    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({ id: 1, email: 'alice@example.test', name: 'Alice' });
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
    expect(cookieNames(res)).toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
    expect(findCookie(res, 'accessToken')).toMatch(/HttpOnly/);
    expect(findCookie(res, 'accessToken')).toMatch(/SameSite=Strict/);

    const [sql, params] = db.one.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO users \(email, password, name, created_at\)/);
    expect(params).toHaveLength(3);
    expect(params).not.toContain('admin');
    expect(params).not.toContain(99);
    expect(params[0]).toBe('alice@example.test'); // email normalisé
    expect(params[1]).not.toBe(PASSWORD);
    expect(await bcrypt.compare(PASSWORD, params[1])).toBe(true);
  });

  test.each([
    [{ email: 'alice@example.test' }, 'champs manquants'],
    [{ email: 'pas-un-email', password: PASSWORD, name: 'A' }, 'email invalide'],
    [{ email: 'a@example.test', password: 'weak', name: 'A' }, 'mot de passe trop faible'],
    [{ email: 'a@example.test', password: 'alllowercase1', name: 'A' }, 'sans majuscule'],
    [{ email: 'a@example.test', password: PASSWORD, name: 123 }, 'mauvais type'],
    [{ email: 'a@example.test', password: PASSWORD, name: 'x'.repeat(101) }, 'nom trop long'],
  ])('inscription invalide (%#, %s) : 400', async (body) => {
    const res = await request(app).post('/api/auth/register').send(body);
    expect(res.status).toBe(400);
    expect(db.one).not.toHaveBeenCalled();
  });

  test('email déjà utilisé : 409', async () => {
    db.oneOrNone.mockResolvedValue(dbUser());
    const res = await request(app).post('/api/auth/register').send({ email: 'alice@example.test', password: PASSWORD, name: 'A' });
    expect(res.status).toBe(409);
  });

  test('conflit d\'unicité en base (course) : 409 et pas 500', async () => {
    db.oneOrNone.mockResolvedValue(null);
    db.one.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' }));
    const res = await request(app).post('/api/auth/register').send({ email: 'alice@example.test', password: PASSWORD, name: 'A' });
    expect(res.status).toBe(409);
  });

  test('autre erreur de base à l\'insertion : 500 générique, aucun cookie', async () => {
    db.oneOrNone.mockResolvedValue(null);
    db.one.mockRejectedValue(Object.assign(new Error('relation "users" does not exist'), { code: '42P01' }));
    const res = await request(app).post('/api/auth/register').send({ email: 'alice@example.test', password: PASSWORD, name: 'A' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/relation|users/);
    expect(cookieNames(res)).toEqual([]);
  });
});

describe('POST /api/auth/login', () => {
  test('connexion valide : 200 et cookies ; jamais de hash dans la réponse', async () => {
    db.oneOrNone.mockResolvedValue(dbUser());
    const res = await request(app).post('/api/auth/login').send({ email: 'alice@example.test', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: 1, email: 'alice@example.test', name: 'Alice' });
    expect(JSON.stringify(res.body)).not.toContain(hashed);
    expect(cookieNames(res)).toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
  });

  test('email inconnu et mauvais mot de passe : même statut et même message (anti-énumération)', async () => {
    db.oneOrNone.mockResolvedValueOnce(null);
    const unknown = await request(app).post('/api/auth/login').send({ email: 'nobody@example.test', password: PASSWORD });
    db.oneOrNone.mockResolvedValueOnce(dbUser());
    const wrong = await request(app).post('/api/auth/login').send({ email: 'alice@example.test', password: 'WrongPass1' });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.message).toBe(wrong.body.message);
    expect(cookieNames(unknown)).toEqual([]);
  });

  test('champs absents : 400', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'alice@example.test' });
    expect(res.status).toBe(400);
  });
});

describe('Jetons d\'accès', () => {
  const verify = (cookie) => request(app).get('/api/auth/verify').set('Cookie', cookie ? [cookie] : []);

  test('absence de cookie : 401', async () => {
    expect((await verify()).status).toBe(401);
  });

  test('jeton valide : 200', async () => {
    const res = await verify(accessCookie());
    expect(res.status).toBe(200);
    expect(res.body.user.userId).toBe(1);
  });

  test('jeton malformé : 401', async () => {
    expect((await verify('accessToken=abc.def.ghi')).status).toBe(401);
  });

  test('jeton expiré : 401', async () => {
    const token = signRaw({ userId: 1, typ: 'access', exp: Math.floor(Date.now() / 1000) - 60 }, ACCESS_SECRET);
    expect((await verify(`accessToken=${token}`)).status).toBe(401);
  });

  test('jeton signé avec un mauvais secret (ancien secret par défaut) : 401', async () => {
    const token = signRaw({ userId: 1, typ: 'access' }, 'your-secret-key-change-in-prod', { expiresIn: 60 });
    expect((await verify(`accessToken=${token}`)).status).toBe(401);
  });

  test('jeton "alg: none" : 401', async () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ userId: 1, typ: 'access', iss: 'smart-budget-api' })}.`;
    expect((await verify(`accessToken=${token}`)).status).toBe(401);
  });

  test('refresh token présenté comme jeton d\'accès : 401', async () => {
    const token = refreshCookie().split('=')[1];
    expect((await verify(`accessToken=${token}`)).status).toBe(401);
  });

  test('jeton sans claim "typ" (ancien format) : 401', async () => {
    const token = signRaw({ userId: 1 }, ACCESS_SECRET, { expiresIn: 60 });
    expect((await verify(`accessToken=${token}`)).status).toBe(401);
  });
});

describe('POST /api/auth/refresh', () => {
  const refresh = (cookie) => request(app).post('/api/auth/refresh').set('Cookie', cookie ? [cookie] : []);

  test('renouvellement valide : nouveaux jetons avec les mêmes claims qu\'à la connexion', async () => {
    db.oneOrNone.mockResolvedValue({ id: 1, email: 'alice@example.test', name: 'Alice', role: 'user', token_version: 0 });
    const res = await refresh(refreshCookie());
    expect(res.status).toBe(200);
    expect(cookieNames(res)).toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
    const access = findCookie(res, 'accessToken').split(';')[0].split('=')[1];
    expect(verifyAccessToken(access)).toMatchObject({ userId: 1, email: 'alice@example.test', role: 'user', typ: 'access' });
  });

  test('cookie absent : 401', async () => {
    expect((await refresh()).status).toBe(401);
  });

  test('jeton mal formé : 401', async () => {
    expect((await refresh('refreshToken=nope')).status).toBe(401);
  });

  test('jeton expiré : 401', async () => {
    const t = signRaw({ userId: 1, tv: 0, typ: 'refresh', exp: Math.floor(Date.now() / 1000) - 60 }, REFRESH_SECRET);
    expect((await refresh(`refreshToken=${t}`)).status).toBe(401);
  });

  test('jeton d\'accès présenté comme refresh token : 401', async () => {
    const t = accessCookie().split('=')[1];
    expect((await refresh(`refreshToken=${t}`)).status).toBe(401);
  });

  test('compte supprimé : 401 et cookies effacés', async () => {
    db.oneOrNone.mockResolvedValue(null);
    const res = await refresh(refreshCookie());
    expect(res.status).toBe(401);
    expect(cookieNames(res)).toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
  });

  test.each([
    [{ userId: 1, typ: 'refresh' }, 'sans tv'],
    [{ userId: 1, tv: -1, typ: 'refresh' }, 'tv négatif'],
    [{ userId: 1, tv: '0', typ: 'refresh' }, 'tv non entier'],
  ])('claim tv invalide (%#, %s) : 401 sans requête en base', async (payload) => {
    const t = signRaw(payload, REFRESH_SECRET, { expiresIn: 60 });
    expect((await refresh(`refreshToken=${t}`)).status).toBe(401);
    expect(db.oneOrNone).not.toHaveBeenCalled();
  });

  test('jeton révoqué (token_version incrémentée après déconnexion) : 401', async () => {
    db.oneOrNone.mockResolvedValue({ id: 1, email: 'a', role: 'user', token_version: 1 });
    expect((await refresh(refreshCookie({ ...USER_A, token_version: 0 }))).status).toBe(401);
  });
});

describe('POST /api/auth/logout', () => {
  test('efface accessToken et refreshToken, et révoque les refresh tokens', async () => {
    const res = await request(app).post('/api/auth/logout').set('Cookie', [refreshCookie()]);
    expect(res.status).toBe(200);
    for (const name of ['accessToken', 'refreshToken']) {
      expect(findCookie(res, name)).toMatch(/Expires=Thu, 01 Jan 1970/);
    }
    expect(db.none).toHaveBeenCalledWith(expect.stringMatching(/token_version = token_version \+ 1/), [1, 0]);
  });

  test('sans cookie : 200 quand même (idempotent)', async () => {
    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(200);
    expect(db.none).not.toHaveBeenCalled();
  });
});

describe('PUT /api/auth/me', () => {
  const put = (body) => request(app).put('/api/auth/me').set('Cookie', [accessCookie()]).send(body);

  test('changement de nom seul : pas de réauthentification nécessaire', async () => {
    db.one.mockResolvedValue({ id: 1, email: 'alice@example.test', name: 'Alicia', role: 'user', token_version: 0 });
    const res = await put({ name: 'Alicia' });
    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('Alicia');
  });

  test('même politique de mot de passe qu\'à l\'inscription (6 caractères refusés)', async () => {
    const res = await put({ password: 'abcdef', currentPassword: PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/8 caractères/);
  });

  test('changement de mot de passe sans mot de passe actuel : 400', async () => {
    expect((await put({ password: 'NewPassword1' })).status).toBe(400);
  });

  test('mot de passe actuel incorrect : 401', async () => {
    db.oneOrNone.mockResolvedValue({ password: hashed });
    expect((await put({ password: 'NewPassword1', currentPassword: 'Wrong1234' })).status).toBe(401);
    expect(db.one).not.toHaveBeenCalled();
  });

  test('changement de mot de passe valide : haché, sessions révoquées, nouveaux cookies', async () => {
    db.oneOrNone.mockResolvedValue({ password: hashed });
    db.one.mockResolvedValue({ id: 1, email: 'alice@example.test', name: 'Alice', role: 'user', token_version: 1 });
    const res = await put({ password: 'NewPassword1', currentPassword: PASSWORD });
    expect(res.status).toBe(200);
    const [sql, params] = db.one.mock.calls[0];
    expect(sql).toMatch(/token_version = token_version \+ 1/);
    expect(params).not.toContain('NewPassword1');
    expect(cookieNames(res)).toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
  });

  test('email déjà pris par un autre compte : 409', async () => {
    db.oneOrNone
      .mockResolvedValueOnce({ password: hashed }) // réauthentification
      .mockResolvedValueOnce({ id: 2 });           // email pris
    expect((await put({ email: 'bob@example.test', currentPassword: PASSWORD })).status).toBe(409);
  });

  test('changement d\'email valide : normalisé, nouveaux jetons avec le nouvel email', async () => {
    db.oneOrNone
      .mockResolvedValueOnce({ password: hashed }) // réauthentification
      .mockResolvedValueOnce(null);                // email libre
    db.one.mockResolvedValue({ id: 1, email: 'alice.new@example.test', name: 'Alice', role: 'user', token_version: 0 });
    const res = await put({ email: ' Alice.New@Example.test', currentPassword: PASSWORD });
    expect(res.status).toBe(200);
    const [sql, params] = db.one.mock.calls[0];
    expect(sql).toMatch(/email = \$1/);
    expect(params).toEqual(['alice.new@example.test', 1]);
    const access = findCookie(res, 'accessToken').split(';')[0].split('=')[1];
    expect(verifyAccessToken(access).email).toBe('alice.new@example.test');
  });

  test('email pris entre la vérification et la mise à jour (course) : 409', async () => {
    db.oneOrNone.mockResolvedValueOnce({ password: hashed }).mockResolvedValueOnce(null);
    db.one.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' }));
    expect((await put({ email: 'bob@example.test', currentPassword: PASSWORD })).status).toBe(409);
  });

  test('autre erreur de base à la mise à jour : 500 générique', async () => {
    db.one.mockRejectedValue(new Error('connection terminated'));
    const res = await put({ name: 'Alicia' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/connection/);
  });

  test('corps vide : 400', async () => {
    expect((await put({})).status).toBe(400);
  });
});

describe('GET /api/auth/export', () => {
  test('n\'exporte que les données de l\'utilisateur du jeton, sans hash', async () => {
    db.oneOrNone
      .mockResolvedValueOnce({ id: 1, email: 'alice@example.test', name: 'Alice' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ profil_type: 'adulte', dettes: null });
    db.any.mockResolvedValue([]);

    const res = await request(app).get('/api/auth/export').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="mes-donnees-/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(res.body)).not.toMatch(/password/);
    // Table héritée "profiles" incluse : l'export couvre toutes les tables purgées à la suppression.
    expect(res.body.legacyProfile).toEqual({ profil_type: 'adulte', dettes: null });
    expect(Object.keys(res.body).sort()).toEqual(
      ['budgets', 'exportDate', 'legacyProfile', 'notifications', 'objectifs', 'profile', 'reports', 'transactions', 'user']
    );

    const allCalls = [...db.any.mock.calls, ...db.oneOrNone.mock.calls];
    expect(allCalls.length).toBe(8);
    allCalls.forEach(([sql, params]) => {
      expect(sql).toMatch(/WHERE (user_)?id = \$1/);
      expect(params).toEqual([1]);
    });
    db.any.mock.calls.concat(db.oneOrNone.mock.calls).forEach(([sql]) => expect(sql).not.toMatch(/password/));
  });

  test('sans authentification : 401', async () => {
    expect((await request(app).get('/api/auth/export')).status).toBe(401);
  });
});

describe('DELETE /api/auth/account', () => {
  const del = (body) => request(app).delete('/api/auth/account').set('Cookie', [accessCookie()]).send(body);

  test('mot de passe absent : 400', async () => {
    expect((await del({})).status).toBe(400);
  });

  test('mot de passe incorrect : 401, rien n\'est supprimé', async () => {
    db.oneOrNone.mockResolvedValue({ password: hashed });
    expect((await del({ password: 'Wrong1234' })).status).toBe(401);
    expect(db.tx).not.toHaveBeenCalled();
  });

  test('suppression : toutes les tables dans une transaction, cookies réels effacés', async () => {
    db.oneOrNone.mockResolvedValue({ password: hashed });
    const res = await del({ password: PASSWORD });
    expect(res.status).toBe(200);
    expect(db.tx).toHaveBeenCalledTimes(1);
    const tables = db.none.mock.calls.map(([sql]) => sql.match(/DELETE FROM (\w+)/)[1]);
    expect(tables).toEqual(['notifications', 'transactions', 'budgets', 'objectifs', 'user_profiles', 'profiles', 'reports', 'users']);
    db.none.mock.calls.forEach(([, params]) => expect(params).toEqual([1]));
    expect(cookieNames(res)).toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
    expect(cookieNames(res)).not.toContain('token');
  });

  test('échec en base pendant la suppression : 500 générique, cookies conservés', async () => {
    db.oneOrNone.mockResolvedValue({ password: hashed });
    db.tx.mockRejectedValue(new Error('connection terminated'));
    const res = await del({ password: PASSWORD });
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Erreur serveur');
    expect(cookieNames(res)).toEqual([]);
  });
});

describe('Rate limiting de l\'authentification', () => {
  test('au-delà de la limite configurée : 429 avec message JSON', async () => {
    let isolatedApp;
    let isolatedDb;
    jest.isolateModules(() => {
      process.env.RATE_LIMIT_AUTH_MAX = '3';
      jest.doMock('../db', () => require('./helpers/mockDb'));
      isolatedDb = require('../db');
      isolatedApp = require('../app');
    });
    process.env.RATE_LIMIT_AUTH_MAX = '1000';
    isolatedDb.db.oneOrNone.mockResolvedValue(null);

    const server = await listenLocal(isolatedApp);
    const statuses = [];
    try {
      for (let i = 0; i < 4; i += 1) {
        const res = await request(server).post('/api/auth/login').send({ email: 'x@example.test', password: 'Password1' });
        statuses.push(res.status);
      }
    } finally {
      await closeServer(server);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });
});
