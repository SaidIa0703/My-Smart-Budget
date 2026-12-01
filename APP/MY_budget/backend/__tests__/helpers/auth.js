const jwt = require('jsonwebtoken');
const { signAccessToken, signRefreshToken } = require('../../lib/tokens');

// Deux utilisateurs fictifs distincts.
const USER_A = { id: 1, email: 'alice@example.test', role: 'user', token_version: 0 };
const USER_B = { id: 2, email: 'bob@example.test', role: 'user', token_version: 0 };

const accessCookie = (user = USER_A) => `accessToken=${signAccessToken(user)}`;
const refreshCookie = (user = USER_A) => `refreshToken=${signRefreshToken(user)}`;

const signRaw = (payload, secret, opts = {}) =>
  jwt.sign(payload, secret, { algorithm: 'HS256', issuer: 'smart-budget-api', ...opts });

const cookieNames = (res) => (res.headers['set-cookie'] || []).map((c) => c.split('=')[0]);
const findCookie = (res, name) => (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${name}=`));

module.exports = { USER_A, USER_B, accessCookie, refreshCookie, signRaw, cookieNames, findCookie };
