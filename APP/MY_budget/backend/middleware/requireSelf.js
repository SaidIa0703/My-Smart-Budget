// À placer après authenticate, sur les routes GET /:userId.
// L'identifiant de l'URL n'est jamais une preuve d'autorisation : il doit être
// égal à celui du jeton. Les requêtes SQL utilisent ensuite req.user.userId.
module.exports = (req, res, next) => {
  const requested = req.params.userId;
  if (!/^\d+$/.test(requested)) {
    return res.status(400).json({ message: 'Identifiant invalide' });
  }
  if (Number(requested) !== req.user.userId) {
    return res.status(403).json({ message: 'Accès interdit' });
  }
  next();
};
