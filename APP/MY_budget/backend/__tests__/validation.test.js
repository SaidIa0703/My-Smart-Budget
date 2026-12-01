// Validation des entrées : champs absents, mauvais types, dates, montants, limites.
jest.mock('../db', () => require('./helpers/mockDb'));

const request = require('supertest');
const { db, resetDb } = require('../db');
const { startServer } = require('./helpers/server');
const app = startServer(require('../app')); // http.Server lié à 127.0.0.1
const { accessCookie } = require('./helpers/auth');

beforeEach(() => resetDb());

const post = (path, body) => request(app).post(path).set('Cookie', [accessCookie()]).send(body);

describe('Transactions', () => {
  const valid = { name: 'Café', category: 'Sorties', amount: -3.8, date: '2026-03-02' };

  test.each([
    [{ ...valid, name: undefined }, 'nom absent'],
    [{ ...valid, name: '   ' }, 'nom vide'],
    [{ ...valid, category: undefined }, 'catégorie absente'],
    [{ ...valid, amount: undefined }, 'montant absent'],
    [{ ...valid, amount: null }, 'montant null (parseFloat("") côté front)'],
    [{ ...valid, amount: 'abc' }, 'montant non numérique'],
    [{ ...valid, amount: 0 }, 'montant nul'],
    [{ ...valid, amount: 1e12 }, 'montant hors DECIMAL(10,2)'],
    [{ ...valid, amount: 1.234 }, 'plus de deux décimales'],
    [{ ...valid, amount: true }, 'booléen'],
    [{ ...valid, date: '2026-02-30' }, 'date impossible'],
    [{ ...valid, date: 'demain' }, 'date non ISO'],
    [{ ...valid, name: 'x'.repeat(256) }, 'nom trop long'],
    [{ ...valid, category: ['a'] }, 'catégorie tableau'],
  ])('refus (%#, %s) : 400 sans insertion', async (body) => {
    const res = await post('/api/transactions/add', body);
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual(expect.any(Array));
    expect(db.one).not.toHaveBeenCalled();
  });

  test('montant en chaîne numérique accepté et converti', async () => {
    db.one.mockResolvedValue({ id: 1 });
    const res = await post('/api/transactions/add', { ...valid, amount: '12.50' });
    expect(res.status).toBe(201);
    expect(db.one.mock.calls[0][1][3]).toBe(12.5);
  });

  test('date absente : la base applique la date du jour', async () => {
    db.one.mockResolvedValue({ id: 1 });
    const res = await post('/api/transactions/add', { name: 'Salaire', category: 'Revenus', amount: 900 });
    expect(res.status).toBe(201);
    expect(db.one.mock.calls[0][0]).toMatch(/COALESCE\(\$5::date, CURRENT_DATE\)/);
    expect(db.one.mock.calls[0][1][4]).toBeNull();
  });

  test('PUT applique la même validation', async () => {
    db.oneOrNone.mockResolvedValue({ user_id: 1 });
    const res = await request(app).put('/api/transactions/3').set('Cookie', [accessCookie()]).send({ ...valid, amount: 'x' });
    expect(res.status).toBe(400);
  });
});

describe('Alertes budgétaires', () => {
  test('dépense qui franchit 70 % : alerte renvoyée et enregistrée', async () => {
    db.one
      .mockResolvedValueOnce({ id: 1, amount: '-60' })   // insertion
      .mockResolvedValueOnce({ total: '60' });           // total du mois
    db.oneOrNone
      .mockResolvedValueOnce({ id: 7, limit: '80' })     // budget
      .mockResolvedValueOnce(null);                      // pas encore notifié
    const res = await post('/api/transactions/add', { name: 'Resto', category: 'Sorties', amount: -60 });
    expect(res.status).toBe(201);
    expect(res.body.alert).toEqual({ threshold: '70', percentage: 75, category: 'Sorties', limit: 80 });
    expect(db.none).toHaveBeenCalledWith(expect.stringMatching(/INSERT INTO notifications/), [1, 7, '70', 'Sorties', '75.00']);
  });

  test('échec du calcul d\'alerte : la transaction reste créée (201, alert null)', async () => {
    db.one.mockResolvedValueOnce({ id: 1 });
    db.oneOrNone.mockRejectedValueOnce(new Error('relation "notifications" does not exist'));
    const res = await post('/api/transactions/add', { name: 'Resto', category: 'Sorties', amount: -60 });
    expect(res.status).toBe(201);
    expect(res.body.alert).toBeNull();
  });

  test('revenu : pas de calcul d\'alerte', async () => {
    db.one.mockResolvedValueOnce({ id: 1 });
    await post('/api/transactions/add', { name: 'Salaire', category: 'Revenus', amount: 900 });
    expect(db.oneOrNone).not.toHaveBeenCalled();
  });
});

describe('Budgets', () => {
  test.each([
    [{ category: 'Sorties' }],
    [{ category: 'Sorties', limit: 0 }],
    [{ category: 'Sorties', limit: -50 }],
    [{ category: '', limit: 50 }],
    [{ category: 'Sorties', limit: 'beaucoup' }],
  ])('refus %j : 400', async (body) => {
    expect((await post('/api/budgets', body)).status).toBe(400);
  });

  test('deux budgets sur la même catégorie : 409', async () => {
    db.oneOrNone.mockResolvedValue({ id: 3 });
    expect((await post('/api/budgets', { category: 'sorties', limit: 50 })).status).toBe(409);
    expect(db.one).not.toHaveBeenCalled();
  });
});

describe('Objectifs', () => {
  test.each([
    [{ name: 'Vacances' }],
    [{ name: 'Vacances', target: 500, deadline: '31/12/2026' }],
    [{ name: 'Vacances', target: 500, current_amount: -1 }],
    [{ name: '', target: 500 }],
  ])('refus %j : 400', async (body) => {
    expect((await post('/api/objectifs', body)).status).toBe(400);
  });

  test('deadline vide et current_amount absent : valeurs par défaut', async () => {
    db.one.mockResolvedValue({ id: 1 });
    const res = await post('/api/objectifs', { name: 'Vacances', target: 500, deadline: '' });
    expect(res.status).toBe(201);
    expect(db.one.mock.calls[0][1]).toEqual([1, 'Vacances', '🎯', 500, 0, null]);
  });
});

describe('Rapports', () => {
  test.each([
    [{}],
    [{ title: 'x', type: 'weekly' }],
    [{ title: 'x', data: [1, 2] }],
    [{ title: 'x', data: 'texte' }],
  ])('refus %j : 400', async (body) => {
    expect((await post('/api/reports', body)).status).toBe(400);
  });
});

describe('Profil (questionnaire)', () => {
  test('ancien nom "revensuMensuels" accepté, tranche et listes correctement stockées', async () => {
    db.one.mockResolvedValue({ user_id: 1 });
    const res = await post('/api/profile/save', {
      userId: 1, profileType: 'etudiant', situationFamiliale: 'seul', nbEnfants: 0,
      revensuMensuels: '500-1500', dettes: ['aucune'], objectifsEpargne: ['vacances', 'urgence'], categoriesPrioritaires: ['alimentation'],
    });
    expect(res.status).toBe(201);
    expect(db.one.mock.calls[0][1]).toEqual([1, 'etudiant', 'seul', 0, '500-1500', '["aucune"]', '["vacances","urgence"]', '["alimentation"]']);
  });

  test.each([
    [{ nbEnfants: -1 }],
    [{ objectifsEpargne: Array.from({ length: 21 }, (_, i) => `o${i}`) }],
    [{ dettes: 'aucune' }],
    [{ profileType: 'x'.repeat(51) }],
  ])('refus %j : 400', async (body) => {
    expect((await post('/api/profile/save', body)).status).toBe(400);
  });
});
