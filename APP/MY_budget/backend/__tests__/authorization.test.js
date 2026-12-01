// Contrôle d'accès (IDOR / BOLA) avec deux utilisateurs fictifs :
// A (id 1) ne doit ni lire, ni modifier, ni supprimer, ni créer pour B (id 2).
jest.mock('../db', () => require('./helpers/mockDb'));

const request = require('supertest');
const { db, resetDb } = require('../db');
const { startServer } = require('./helpers/server');
const app = startServer(require('../app')); // http.Server lié à 127.0.0.1
const { USER_A, accessCookie } = require('./helpers/auth');

beforeEach(() => resetDb());

const asA = (req) => req.set('Cookie', [accessCookie(USER_A)]);

const RESOURCES = [
  {
    name: 'transactions',
    list: '/api/transactions',
    item: '/api/transactions',
    create: { path: '/api/transactions/add', body: { name: 'Café', category: 'Sorties', amount: -3.8, date: '2026-03-02' } },
    update: { name: 'Café', category: 'Sorties', amount: -4, date: '2026-03-02' },
  },
  {
    name: 'budgets',
    list: '/api/budgets',
    item: '/api/budgets',
    create: { path: '/api/budgets', body: { category: 'Sorties', limit: 80 } },
    update: { category: 'Sorties', limit: 90 },
  },
  {
    name: 'objectifs',
    list: '/api/objectifs',
    item: '/api/objectifs',
    create: { path: '/api/objectifs', body: { name: 'Vacances', target: 500 } },
    update: { name: 'Vacances', target: 600 },
  },
  {
    name: 'reports',
    list: '/api/reports',
    item: '/api/reports',
    create: { path: '/api/reports', body: { title: 'Bilan mars', data: { total: 1 } } },
    update: null, // pas de modification de rapport dans l'API
  },
];

describe.each(RESOURCES)('$name', (r) => {
  test('A lit ses propres données : la requête SQL est filtrée par l\'id du jeton', async () => {
    db.any.mockResolvedValue([{ id: 10, user_id: 1 }]);
    const res = await asA(request(app).get(`${r.list}/1`));
    expect(res.status).toBe(200);
    expect(db.any).toHaveBeenCalledWith(expect.stringMatching(/user_id = \$1/), [1]);
  });

  test('A ne peut pas lire les données de B : 403, aucune requête', async () => {
    const res = await asA(request(app).get(`${r.list}/2`));
    expect(res.status).toBe(403);
    expect(db.any).not.toHaveBeenCalled();
  });

  test('identifiant d\'utilisateur non numérique : 400', async () => {
    const res = await asA(request(app).get(`${r.list}/abc`));
    expect([400, 404]).toContain(res.status);
    expect(db.any).not.toHaveBeenCalled();
  });

  test('A ne peut pas créer au nom de B : userId/user_id du corps ignorés', async () => {
    db.oneOrNone.mockResolvedValue(null);
    db.one.mockResolvedValue({ id: 11, user_id: 1 });
    const res = await asA(request(app).post(r.create.path))
      .send({ ...r.create.body, userId: 2, user_id: 2 });
    expect(res.status).toBe(201);
    const insert = db.one.mock.calls.find(([sql]) => /INSERT INTO/.test(sql));
    expect(insert[1][0]).toBe(1);
    expect(insert[1]).not.toContain(2);
  });

  if (r.update) {
    test('A ne peut pas modifier une ressource de B : 403, aucune mise à jour', async () => {
      db.oneOrNone.mockResolvedValue({ user_id: 2 });
      const res = await asA(request(app).put(`${r.item}/42`)).send(r.update);
      expect(res.status).toBe(403);
      expect(db.one).not.toHaveBeenCalled();
      expect(db.oneOrNone).toHaveBeenCalledTimes(1);
    });

    test('A modifie sa ressource : UPDATE filtré par id ET user_id', async () => {
      db.oneOrNone.mockImplementation(async (sql) => {
        if (/SELECT user_id FROM/.test(sql)) return { user_id: 1 }; // ownerGuard
        if (/UPDATE/.test(sql)) return { id: 42, user_id: 1 };
        return null; // contrôle de catégorie en double
      });
      const res = await asA(request(app).put(`${r.item}/42`)).send(r.update);
      expect(res.status).toBe(200);
      const update = db.oneOrNone.mock.calls.find(([sql]) => /UPDATE/.test(sql));
      expect(update[0]).toMatch(/WHERE id = \$\d+ AND user_id = \$\d+/);
      expect(update[1].slice(-2)).toEqual([42, 1]);
    });
  }

  test('A ne peut pas supprimer une ressource de B : 403, aucune suppression', async () => {
    db.oneOrNone.mockResolvedValue({ user_id: 2 });
    const res = await asA(request(app).delete(`${r.item}/42`));
    expect(res.status).toBe(403);
    expect(db.result).not.toHaveBeenCalled();
  });

  test('suppression de sa propre ressource : DELETE filtré par id ET user_id', async () => {
    db.oneOrNone.mockResolvedValue({ user_id: 1 });
    const res = await asA(request(app).delete(`${r.item}/42`));
    expect(res.status).toBe(200);
    expect(db.result).toHaveBeenCalledWith(expect.stringMatching(/WHERE id = \$1 AND user_id = \$2/), [42, 1]);
  });

  test('ressource inexistante : 404', async () => {
    db.oneOrNone.mockResolvedValue(null);
    const res = await asA(request(app).delete(`${r.item}/999`));
    expect(res.status).toBe(404);
  });

  test('identifiant de ressource invalide : 400 (et pas 500)', async () => {
    const res = await asA(request(app).delete(`${r.item}/1abc`));
    expect(res.status).toBe(400);
    expect(db.oneOrNone).not.toHaveBeenCalled();
  });
});

describe('Routes spécialisées des transactions', () => {
  test('/stats/:userId de B : 403', async () => {
    expect((await asA(request(app).get('/api/transactions/stats/2'))).status).toBe(403);
  });

  test('/notifications/:userId de B : 403', async () => {
    expect((await asA(request(app).get('/api/transactions/notifications/2'))).status).toBe(403);
  });
});

describe('Profil', () => {
  test('A ne peut pas lire le profil de B : 403', async () => {
    expect((await asA(request(app).get('/api/profile/2'))).status).toBe(403);
    expect(db.oneOrNone).not.toHaveBeenCalled();
  });

  test('A lit son profil au format du questionnaire', async () => {
    db.oneOrNone.mockResolvedValue({
      user_id: 1, profile_type: 'etudiant', situation_familiale: 'seul', nb_enfants: 0,
      revenus_tranche: '500-1500', dettes: '["aucune"]', objectifs_epargne: '["vacances"]', categories_prioritaires: 'alimentation, transport',
    });
    const res = await asA(request(app).get('/api/profile/1'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      exists: true,
      profile: expect.objectContaining({
        profileType: 'etudiant',
        revenusMensuels: '500-1500',
        dettes: ['aucune'],
        objectifsEpargne: ['vacances'],
        categoriesPrioritaires: ['alimentation', 'transport'],
      }),
    });
  });

  test('A ne peut pas enregistrer un profil au nom de B', async () => {
    db.one.mockResolvedValue({ user_id: 1 });
    const res = await asA(request(app).post('/api/profile/save')).send({ userId: 2, profileType: 'etudiant' });
    expect(res.status).toBe(201);
    expect(db.one.mock.calls[0][1][0]).toBe(1);
  });
});
