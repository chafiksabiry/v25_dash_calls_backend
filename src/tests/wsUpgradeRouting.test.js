const http = require('http');
const WebSocket = require('ws');

jest.mock('../services/vertexai.service', () => ({}));
jest.mock('../services/aiOutboundCallService', () => ({
  getActiveSession: () => null,
  getSessionByStreamToken: (t) => (t === 'jeton-actif' ? { callControlId: 'CA_test', telephonyProvider: 'twilio' } : null),
  resolveStreamToken: () => null,
}));

const setupAiVoiceBridge = require('../websocket/aiVoiceBridge');
const setupSpeechToTextWebSocket = require('../websocket/speechToText');

// Les deux serveurs WebSocket partagent le même serveur HTTP (comme dans app.js) : chacun ne doit prendre que son chemin.
describe('aiguillage des connexions WebSocket', () => {
  let server;
  let port;
  beforeAll((done) => {
    server = http.createServer();
    setupAiVoiceBridge(server);
    setupSpeechToTextWebSocket(server);
    server.listen(0, () => { port = server.address().port; done(); });
  });
  afterAll(() => new Promise((resolve) => { server.close(() => resolve()); }));

  const closeOf = (path) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    ws.on('error', () => {});
    ws.on('close', (code, reason) => resolve({ code, reason: String(reason) }));
  });

  it('/ai-voice-stream : fermeture propre par l’agent IA (1008 no_session), jamais une réponse 400 écrite dans le flux (1006)', async () => {
    expect(await closeOf('/ai-voice-stream/jeton-inconnu')).toEqual({ code: 1008, reason: 'no_session' });
  });

  it('/ai-voice-stream avec une session : la connexion reste ouverte (avant correctif, « 400 Bad Request » écrit dans le flux la coupait : Twilio 31924)', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ai-voice-stream/jeton-actif`);
    const outcome = await new Promise((resolve) => {
      ws.on('error', () => {});
      ws.on('close', (code) => resolve(`fermée ${code}`));
      ws.on('open', () => setTimeout(() => resolve(ws.readyState === WebSocket.OPEN ? 'ouverte' : 'fermée'), 300));
    });
    ws.terminate();
    expect(outcome).toBe('ouverte');
  });

  it('/speech-to-text : connexion acceptée', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/speech-to-text`);
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    ws.close();
  });
});
