const jwt = require('jsonwebtoken');

/**
 * Secret des jetons de service vers le service de connaissance : KNOWLEDGEBASE_JWT_SECRET (le JWT_SECRET du service
 * de connaissance, en référence Railway) quand les deux services n'ont pas le même JWT_SECRET, sinon JWT_SECRET.
 * Sans lui, chaque recherche de l'agent IA est refusée (401) et l'agent ne sait rien de l'entreprise.
 */
function knowledgeServiceSecret(env = process.env) {
  return env.KNOWLEDGEBASE_JWT_SECRET || env.JWT_SECRET || '';
}

/**
 * Jeton de service court pour lire le service de connaissance (scripts d'un gig, requête RAG).
 * Le service de connaissance n'accepte la portée « kb-read » que sur ces lectures.
 * Retourne des en-têtes vides si aucun secret n'est défini (l'appel sera alors refusé, sans secret de repli).
 */
function knowledgeReadHeaders() {
  const secret = knowledgeServiceSecret();
  if (!secret) return {};
  return { Authorization: `Bearer ${jwt.sign({ scope: 'kb-read' }, secret, { expiresIn: '2m' })}` };
}

module.exports = { knowledgeReadHeaders, knowledgeServiceSecret };
