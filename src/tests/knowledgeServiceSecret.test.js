const { knowledgeServiceSecret } = require('../utils/knowledgeServiceToken');

describe('secret des jetons vers le service de connaissance', () => {
  test('le secret du service de connaissance prime', () => {
    expect(knowledgeServiceSecret({ KNOWLEDGEBASE_JWT_SECRET: 'kb', JWT_SECRET: 'own' })).toBe('kb');
  });
  test('sinon le JWT_SECRET partagé', () => {
    expect(knowledgeServiceSecret({ JWT_SECRET: 'own' })).toBe('own');
  });
  test('rien sans secret', () => {
    expect(knowledgeServiceSecret({})).toBe('');
  });
});
