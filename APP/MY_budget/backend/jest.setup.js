// Secrets factices, uniquement pour les tests (jamais utilisés ailleurs).
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-access-secret-0123456789abcdef-0123456789';
process.env.REFRESH_SECRET = 'test-refresh-secret-0123456789abcdef-012345678';
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.RATE_LIMIT_AUTH_MAX = process.env.RATE_LIMIT_AUTH_MAX || '1000';
process.env.RATE_LIMIT_GLOBAL_MAX = process.env.RATE_LIMIT_GLOBAL_MAX || '10000';
