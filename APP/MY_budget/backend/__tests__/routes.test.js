// Matrice des routes : existence, absence d'anciennes routes publiques,
// authentification obligatoire, ordre de correspondance, santé, CORS, erreurs.
jest.mock('../db', () => require('./helpers/mockDb'));

const request = require('supertest');
const { db, ping, resetDb } = require('../db');
const { startServer } = require('./helpers/server');
const app = startServer(require('../app')); // http.Server lié à 127.0.0.1
const { accessCookie } = require('./helpers/auth');

beforeEach(() => resetDb());

const PRIVATE_ROUTES = [
  ['get', '/api/auth/verify'],
  ['put', '/api/auth/me'],
  ['get', '/api/auth/export'],
  ['delete', '/api/auth/account'],
  ['post', '/api/profile/save'],
  ['get', '/api/profile/1'],
  ['post', '/api/transactions/add'],
  ['get', '/api/transactions/1'],
  ['get', '/api/transactions/stats/1'],
  ['get', '/api/transactions/notifications/1'],
  ['put', '/api/transactions/1'],
  ['delete', '/api/transactions/1'],
  ['get', '/api/budgets/1'],
  ['post', '/api/budgets'],
  ['put', '/api/budgets/1'],
  ['delete', '/api/budgets/1'],
  ['get', '/api/objectifs/1'],
  ['post', '/api/objectifs'],
  ['put', '/api/objectifs/1'],
  ['delete', '/api/objectifs/1'],
  ['get', '/api/reports/1'],
  ['post', '/api/reports'],
  ['delete', '/api/reports/1'],
];

describe('Routes privées sans session', () => {
  test.each(PRIVATE_ROUTES)('%s %s → 401 sans toucher la base', async (method, path) => {
    const res = await request(app)[method](path).send({});
    expect(res.status).toBe(401);
    Object.values(db).forEach((fn) => expect(fn).not.toHaveBeenCalled());
  });
});

describe('Anciennes routes dupliquées de index.js (publiques en production)', () => {
  test.each([
    ['get', '/api/transactions'],
    ['post', '/api/transactions'],
    ['get', '/api/reports'],
    ['post', '/api/reports/'],
    ['get', '/api/stats'],
  ])('%s %s n\'expose plus de données', async (method, path) => {
    const res = await request(app)[method](path).send({ title: 'x', user_id: 1, label: 'x', amount: 1 });
    expect([401, 404]).toContain(res.status);
    expect(db.any).not.toHaveBeenCalled();
    expect(db.query).toBeUndefined();
  });

  test('GET /api/transactions sans id : 404 JSON, même authentifié', async () => {
    const res = await request(app).get('/api/transactions').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/json/);
  });

  test('DELETE /api/transactions/:id passe toujours par ownerGuard', async () => {
    db.oneOrNone.mockResolvedValue({ user_id: 2 });
    const res = await request(app).delete('/api/transactions/5').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(403);
  });
});

describe('Correspondance des chemins', () => {
  test('/stats/:userId est traité par le gestionnaire de statistiques', async () => {
    db.one.mockResolvedValue({ total_revenus: '0', total_depenses: '0', total_transactions: '0' });
    const res = await request(app).get('/api/transactions/stats/1').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(200);
    expect(db.one.mock.calls[0][0]).toMatch(/total_revenus/);
    expect(db.any).not.toHaveBeenCalled();
  });

  test('/notifications/:userId est traité par le gestionnaire de notifications', async () => {
    db.any.mockResolvedValue([]);
    const res = await request(app).get('/api/transactions/notifications/1').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(200);
    expect(db.any.mock.calls[0][0]).toMatch(/FROM notifications/);
  });

  test('/:userId renvoie bien les transactions', async () => {
    db.any.mockResolvedValue([]);
    await request(app).get('/api/transactions/1').set('Cookie', [accessCookie()]);
    expect(db.any.mock.calls[0][0]).toMatch(/FROM transactions/);
  });

  test('route inexistante : 404 JSON avec identifiant de requête', async () => {
    const res = await request(app).get('/api/inconnue');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route introuvable', requestId: expect.any(String) });
  });

  test('méthode non prise en charge (PATCH) : 404 JSON', async () => {
    const res = await request(app).patch('/api/budgets/1').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/json/);
  });
});

describe('Racine', () => {
  test('GET / : nom de l\'API uniquement, sans liste de routes ni version', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Smart Budget API' });
  });
});

describe('Santé', () => {
  test('/health : 200 sans détail d\'infrastructure', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'OK' });
  });

  test('/health/ready : 200 quand PostgreSQL répond', async () => {
    expect((await request(app).get('/health/ready')).status).toBe(200);
  });

  test('/health/ready : 503 quand PostgreSQL est indisponible, sans fuite', async () => {
    ping.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|5432/);
  });
});

describe('Gestion des erreurs', () => {
  test('PostgreSQL indisponible : 500 générique, aucun détail SQL, requestId présent', async () => {
    db.any.mockRejectedValue(Object.assign(new Error('relation "transactions" does not exist'), { code: '42P01' }));
    const res = await request(app).get('/api/transactions/1').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Erreur serveur', requestId: expect.any(String) });
    expect(res.headers['x-request-id']).toBe(res.body.requestId);
  });

  test('journal : une seule ligne par erreur (retours à la ligne neutralisés)', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      db.any.mockRejectedValue(new Error('ligne 1\n[faux] 200 OK\r\nligne 3'));
      await request(app).get('/api/transactions/1').set('Cookie', [accessCookie()]);
      expect(spy).toHaveBeenCalledTimes(1);
      const [line] = spy.mock.calls[0];
      expect(line).not.toMatch(/[\r\n]/);
      expect(line).toMatch(/GET \/api\/transactions\/1/);
    } finally {
      spy.mockRestore();
    }
  });

  test('erreur inattendue dans ownerGuard : 500 générique', async () => {
    db.oneOrNone.mockRejectedValue(new Error('boom'));
    const res = await request(app).delete('/api/budgets/1').set('Cookie', [accessCookie()]);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/boom/);
  });

  test('JSON malformé : 400 JSON (pas de page HTML)', async () => {
    const res = await request(app).post('/api/budgets')
      .set('Cookie', [accessCookie()])
      .set('Content-Type', 'application/json')
      .send('{"category": ');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/json/);
  });

  test('charset non pris en charge : 415 JSON générique (pas 500)', async () => {
    const res = await request(app).post('/api/budgets')
      .set('Cookie', [accessCookie()])
      .set('Content-Type', 'application/json; charset=iso-8859-1')
      .send('{"category":"x","limit":1}');
    expect(res.status).toBe(415);
    expect(res.body).toEqual({ message: 'Requête invalide', requestId: expect.any(String) });
  });

  test('jeton encore valide après suppression du compte (clé étrangère) : 401, pas 500', async () => {
    db.one.mockRejectedValue(Object.assign(new Error('insert or update violates foreign key constraint "budgets_user_id_fkey"'), { code: '23503' }));
    db.oneOrNone.mockResolvedValue(null);
    const res = await request(app).post('/api/budgets')
      .set('Cookie', [accessCookie()])
      .send({ category: 'Transport', limit: 50 });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toMatch(/foreign|budgets_user_id_fkey/);
  });

  test('refus d\'authentification : même format JSON que les autres erreurs (requestId)', async () => {
    const res = await request(app).get('/api/budgets/1');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: 'Non authentifié', requestId: expect.any(String) });
  });

  test('réponses de l\'API non mises en cache ; sondes de santé non concernées', async () => {
    db.any.mockResolvedValue([]);
    const api = await request(app).get('/api/budgets/1').set('Cookie', [accessCookie()]);
    expect(api.headers['cache-control']).toBe('no-store');
    const health = await request(app).get('/health');
    expect(health.headers['cache-control']).toBeUndefined();
  });

  test('corps trop volumineux : 413', async () => {
    const res = await request(app).post('/api/reports')
      .set('Cookie', [accessCookie()])
      .send({ title: 'x', data: { blob: 'x'.repeat(20000) } });
    expect(res.status).toBe(413);
  });

  test('X-Request-Id fourni par le client est réutilisé s\'il est sûr', async () => {
    const res = await request(app).get('/health').set('X-Request-Id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
    const bad = await request(app).get('/health').set('X-Request-Id', '<script>');
    expect(bad.headers['x-request-id']).not.toBe('<script>');
  });
});

describe('CORS, CSRF et en-têtes de sécurité', () => {
  test('origine autorisée : en-têtes CORS avec credentials', async () => {
    const res = await request(app).get('/health').set('Origin', 'http://localhost:3000');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  test('origine inconnue : aucun en-tête CORS', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('pré-requête OPTIONS d\'une origine autorisée : 204', async () => {
    const res = await request(app).options('/api/budgets')
      .set('Origin', 'http://localhost:3000')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-methods']).toMatch(/POST/);
  });

  test('requête modifiante depuis une origine inconnue : 403 avant toute action', async () => {
    const res = await request(app).post('/api/budgets')
      .set('Origin', 'https://evil.example')
      .set('Cookie', [accessCookie()])
      .send({ category: 'x', limit: 10 });
    expect(res.status).toBe(403);
    expect(db.one).not.toHaveBeenCalled();
  });

  test('Helmet actif et X-Powered-By absent', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
