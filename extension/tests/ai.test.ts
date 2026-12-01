import { describe, expect, it } from 'vitest';
import { buildReplyRequest, buildTranscribeRequest, buildTranslateRequest, maskKey, modelPath, parseGeminiResponse } from '../src/shared/ai';

describe('IA (Gemini)', () => {
  it('monta a conversa: junta turnos seguidos, começa e termina com o cliente, máx. 20 mensagens', () => {
    const history = [
      { role: 'model' as const, text: 'Olá! Posso ajudar?' },
      { role: 'user' as const, text: 'Oi' },
      { role: 'user' as const, text: 'quanto custa?' },
      { role: 'model' as const, text: 'R$ 10' },
      { role: 'user' as const, text: '  ' },
    ];
    const r = buildReplyRequest(history, { instructions: 'Loja de bolos.', temperature: 0.5 });
    expect(r.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(r.contents[0].parts[0].text).toBe('Oi\nquanto custa?');
    expect(r.systemInstruction?.parts[0].text).toContain('Loja de bolos.');
    expect(r.generationConfig?.temperature).toBe(0.5);
    const many = Array.from({ length: 40 }, (_, i) => ({ role: (i % 2 ? 'model' : 'user') as 'user' | 'model', text: `m${i}` }));
    const r2 = buildReplyRequest(many, { instructions: '', temperature: 9 });
    expect(r2.contents.map((c) => c.parts[0].text).join(' ')).not.toContain('m19');
    expect(r2.generationConfig?.temperature).toBe(2);
  });

  it('tradução e transcrição', () => {
    expect(buildTranslateRequest('hello', 'português').systemInstruction?.parts[0].text).toContain('português');
    const tr = buildTranscribeRequest('data:audio/ogg; codecs=opus;base64,AAAA');
    expect(tr.contents[0].parts[0].inline_data).toEqual({ mime_type: 'audio/ogg', data: 'AAAA' });
    expect(() => buildTranscribeRequest('nada')).toThrow();
  });

  it('lê a resposta e os erros', () => {
    expect(parseGeminiResponse({ candidates: [{ content: { parts: [{ text: 'Olá ' }, { text: 'mundo' }] } }] })).toEqual({ ok: true, text: 'Olá mundo' });
    expect(parseGeminiResponse({ error: { message: 'API key not valid' } })).toEqual({ ok: false, error: 'API key not valid' });
    expect(parseGeminiResponse({ promptFeedback: { blockReason: 'SAFETY' } }).ok).toBe(false);
    expect(parseGeminiResponse({ candidates: [] }).ok).toBe(false);
  });

  it('endereço do modelo e chave mascarada', () => {
    expect(modelPath('models/gemini-2.5-flash')).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(maskKey('AIzaSyABCDEFGH1234')).toBe('AIza…1234');
    expect(maskKey('')).toBe('');
  });
});

describe('modelo fora do ar', () => {
  it('reconhece o erro do Gemini', async () => {
    const { isModelUnavailable } = await import('../src/shared/ai');
    expect(isModelUnavailable('This model models/gemini-2.5-flash is no longer available to new users.')).toBe(true);
    expect(isModelUnavailable('models/foo is not found for API version v1beta')).toBe(true);
    expect(isModelUnavailable('API key not valid. Please pass a valid API key.')).toBe(false);
  });

  it('escolhe o flash estável mais novo e nunca o atual', async () => {
    const { pickFallbackModel } = await import('../src/shared/ai');
    const list = ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.10-flash-preview', 'gemini-3.8-flash-lite', 'gemini-3.8-pro'];
    expect(pickFallbackModel(list, 'gemini-2.5-flash')).toBe('gemini-3.8-flash');
    expect(pickFallbackModel(['gemini-3.10-flash-preview', 'gemini-3.8-flash-lite'], 'x')).toBe('gemini-3.10-flash-preview');
    expect(pickFallbackModel(['gemini-2.5-flash'], 'gemini-2.5-flash')).toBeNull();
  });
});

describe('Interactions API', () => {
  it('converte pedido simples, com áudio e com conversa', async () => {
    const { toInteractionsRequest, buildTranscribeRequest, buildReplyRequest } = await import('../src/shared/ai');
    const simple = toInteractionsRequest({ contents: [{ role: 'user', parts: [{ text: 'oi' }] }], generationConfig: { temperature: 0, maxOutputTokens: 256 } }, 'models/gemini-3.8-flash');
    expect(simple).toEqual({ model: 'gemini-3.8-flash', input: [{ type: 'text', text: 'oi' }], generation_config: { max_output_tokens: 256 } });
    const audio = toInteractionsRequest(buildTranscribeRequest('data:audio/ogg;base64,AAAA'), 'gemini-3.8-flash') as { input: { type: string; mime_type?: string }[]; system_instruction?: string };
    expect(audio.input[0]).toEqual({ type: 'audio', data: 'AAAA', mime_type: 'audio/ogg' });
    expect(audio.system_instruction).toMatch(/Transcreva/);
    const chat = toInteractionsRequest(buildReplyRequest([{ role: 'user', text: 'Tem pronta entrega?' }, { role: 'model', text: 'Tenho sim' }, { role: 'user', text: 'Quanto custa?' }], { instructions: '', temperature: 0.7 }), 'gemini-3.8-flash') as { input: string };
    expect(chat.input).toContain('Cliente: Tem pronta entrega?');
    expect(chat.input).toContain('Você: Tenho sim');
  });

  it('lê o texto da resposta', async () => {
    const { parseInteractionsResponse, shouldTryInteractions } = await import('../src/shared/ai');
    expect(parseInteractionsResponse({ status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: 'OK' }] }] })).toEqual({ ok: true, text: 'OK' });
    expect(parseInteractionsResponse({ error: { message: 'bad' } })).toEqual({ ok: false, error: 'bad' });
    expect(shouldTryInteractions('API key not valid. Please pass a valid API key.')).toBe(true);
    expect(shouldTryInteractions('Quota exceeded')).toBe(false);
  });
});

describe('sobrecarga do Google', () => {
  it('reconhece "high demand" e não confunde com chave inválida', async () => {
    const { isModelBusy } = await import('../src/shared/ai');
    expect(isModelBusy('This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.')).toBe(true);
    expect(isModelBusy('API key not valid. Please pass a valid API key.')).toBe(false);
  });
});

describe('buildRewriteRequest', () => {
  it('manda o texto do usuário e pede só o texto reescrito', async () => {
    const { buildRewriteRequest } = await import('../src/shared/ai');
    const r = buildRewriteRequest('oi tudo bem quero saber o preso', 'fix', { instructions: 'Loja de LED' });
    expect(r.contents).toEqual([{ role: 'user', parts: [{ text: 'oi tudo bem quero saber o preso' }] }]);
    const sys = r.systemInstruction?.parts[0].text ?? '';
    expect(sys).toMatch(/ortografia/);
    expect(sys).toMatch(/Loja de LED/);
    expect(r.generationConfig?.temperature).toBeLessThan(0.3);
  });
});
