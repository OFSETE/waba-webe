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

describe('NVIDIA (formato OpenAI)', () => {
  it('converte o pedido: system, user/assistant, temperatura e limite', async () => {
    const { toOpenAiRequest } = await import('../src/shared/ai');
    const r = toOpenAiRequest({
      systemInstruction: { parts: [{ text: 'Seja breve.' }] },
      contents: [{ role: 'user', parts: [{ text: 'oi' }] }, { role: 'model', parts: [{ text: 'olá!' }] }, { role: 'user', parts: [{ text: 'preço?' }] }],
      generationConfig: { temperature: 0.5, maxOutputTokens: 300 },
    }, 'meta/llama-3.3-70b-instruct');
    expect(r).toEqual({
      model: 'meta/llama-3.3-70b-instruct',
      stream: false,
      temperature: 0.5,
      max_tokens: 300,
      messages: [
        { role: 'system', content: 'Seja breve.' },
        { role: 'user', content: 'oi' },
        { role: 'assistant', content: 'olá!' },
        { role: 'user', content: 'preço?' },
      ],
    });
  });

  it('recusa áudio (só o Gemini transcreve)', async () => {
    const { toOpenAiRequest } = await import('../src/shared/ai');
    expect(() => toOpenAiRequest({ contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'audio/ogg', data: 'AAA' } }] }] }, 'x')).toThrow('media_unsupported');
  });

  it('lê a resposta, tira o <think> e reconhece erros', async () => {
    const { parseOpenAiResponse, isModelBusy } = await import('../src/shared/ai');
    expect(parseOpenAiResponse({ choices: [{ message: { content: '<think>hmm</think>\nOK' } }] })).toEqual({ ok: true, text: 'OK' });
    expect(parseOpenAiResponse({ choices: [{ message: { content: '' } }] })).toEqual({ ok: false, error: 'empty' });
    const busy = parseOpenAiResponse({ status: 429, title: 'Too Many Requests' }, 429);
    expect(busy.ok).toBe(false);
    expect(isModelBusy(!busy.ok ? busy.error : '')).toBe(true);
    const bad = parseOpenAiResponse({ status: 401, detail: 'Authentication failed' }, 401);
    expect(!bad.ok && bad.error).toMatch(/Authentication failed/);
  });

  it('lista só modelos de conversa', async () => {
    const { filterNvidiaModels } = await import('../src/shared/ai');
    expect(filterNvidiaModels(['nvidia/nv-embedqa-e5-v5', 'meta/llama-3.3-70b-instruct', 'nvidia/llama-3.1-nemoguard-8b-content-safety', 'deepseek-ai/deepseek-r1'])).toEqual(['deepseek-ai/deepseek-r1', 'meta/llama-3.3-70b-instruct']);
  });
});

describe('modelos do Gemini que funcionam', () => {
  it('tira da lista o que não é de conversa ou está marcado como descontinuado', async () => {
    const { isChatGeminiModel } = await import('../src/shared/ai');
    expect(isChatGeminiModel('models/gemini-3.8-flash')).toBe(true);
    expect(isChatGeminiModel('gemini-2.5-flash-preview-tts')).toBe(false);
    expect(isChatGeminiModel('gemini-2.0-flash-exp-image-generation')).toBe(false);
    expect(isChatGeminiModel('text-embedding-004')).toBe(false);
    expect(isChatGeminiModel('gemini-1.5-flash', 'Deprecated: will be shut down soon')).toBe(false);
  });

  it('decide pelo teste rápido: respondeu ou só está ocupado = funciona', async () => {
    const { probeSaysWorking } = await import('../src/shared/ai');
    expect(probeSaysWorking('')).toBe(true);
    expect(probeSaysWorking('empty: MAX_TOKENS')).toBe(true);
    expect(probeSaysWorking('The model is overloaded. UNAVAILABLE HTTP 503')).toBe(true);
    expect(probeSaysWorking('models/gemini-1.5-pro is not found for API version v1beta NOT_FOUND HTTP 404')).toBe(false);
    expect(probeSaysWorking('Gemini 2.0 Flash is no longer available to new users HTTP 404')).toBe(false);
    expect(probeSaysWorking('Quota exceeded for metric: generate_content_free_tier_requests, limit: 0 RESOURCE_EXHAUSTED HTTP 429')).toBe(false);
  });
});

describe('chave da NVIDIA', () => {
  it('limpa o que vem colado junto', async () => {
    const { normalizeNvidiaKey, isNvidiaBadKey } = await import('../src/shared/ai');
    expect(normalizeNvidiaKey('  "nvapi-AbC_12-x"  ')).toBe('nvapi-AbC_12-x');
    expect(normalizeNvidiaKey('Bearer nvapi-AbC')).toBe('nvapi-AbC');
    expect(normalizeNvidiaKey('NVIDIA_API_KEY=nvapi-AbC')).toBe('nvapi-AbC');
    expect(normalizeNvidiaKey('Authorization: Bearer xyz')).toBe('xyz');
    expect(isNvidiaBadKey('Invalid JWT serialization: Missing dot delimiter(s) (HTTP 401)')).toBe(true);
    expect(isNvidiaBadKey('Too Many Requests (HTTP 429)')).toBe(false);
  });
});
