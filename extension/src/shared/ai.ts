// Inteligência artificial com o Google Gemini (opcional; só funciona com a SUA chave de API).
// Funções puras para montar pedidos e ler respostas — o envio fica no background.

export const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com';
// O Google aposenta modelos de tempos em tempos; quando o escolhido some, AiClient troca sozinho
// por outro da conta (pickFallbackModel).
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
/** A referência manda as últimas 20 mensagens de texto da conversa como contexto (app.min.js, evento newMsg). */
export const AI_HISTORY_MESSAGES = 20;

export interface AiSettings {
  apiKey: string;
  model: string;
  /** Instruções gerais (quem é você, o que vende, tom de voz...). */
  instructions: string;
  /** Idioma para onde "Traduzir" leva as mensagens (ex.: português do Brasil). */
  translateTo: string;
  temperature: number;
}

export function defaultAiSettings(): AiSettings {
  return {
    apiKey: '',
    model: DEFAULT_GEMINI_MODEL,
    instructions: '',
    translateTo: 'português do Brasil',
    temperature: 0.7,
  };
}

export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

export interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
}

export interface GeminiRequest {
  systemInstruction?: { parts: GeminiPart[] };
  contents: { role: 'user' | 'model'; parts: GeminiPart[] }[];
  generationConfig?: { temperature?: number; maxOutputTokens?: number };
}

/** Erro do Gemini que significa "este modelo não existe mais / não está liberado para a sua chave". */
export function isModelUnavailable(error: string): boolean {
  return /no longer available|not found for API version|is not found|is not supported for generateContent|has been deprecated|was deprecated|HTTP 404/i.test(error);
}

/** Erro de sobrecarga temporária do Google ("high demand", 503, 429 por excesso no servidor). */
export function isModelBusy(error: string): boolean {
  return /high demand|overloaded|currently unavailable|UNAVAILABLE|try again later|HTTP 503|HTTP 500|RESOURCE_EXHAUSTED/i.test(error);
}

function versionOf(name: string): number[] {
  return (/gemini-([\d.]+)/.exec(name)?.[1] ?? '0').split('.').map(Number);
}

function newerFirst(a: string, b: string): number {
  const va = versionOf(a);
  const vb = versionOf(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) if ((vb[i] ?? 0) !== (va[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
  return 0;
}

/**
 * Modelo para usar no lugar de um que saiu do ar: o "flash" estável mais novo da conta
 * (sem -preview/-exp/-lite); se não houver, qualquer flash; se não, o mais novo da lista.
 */
export function pickFallbackModel(models: string[], current = ''): string | null {
  const list = models.map((m) => m.replace(/^models\//, '')).filter((m) => m && m !== current.replace(/^models\//, ''));
  const stable = list.filter((m) => /^gemini-[\d.]+-flash$/.test(m)).sort(newerFirst);
  if (stable.length) return stable[0];
  const flash = list.filter((m) => /flash/.test(m) && !/lite|image|tts|audio|live|embedding/.test(m)).sort(newerFirst);
  if (flash.length) return flash[0];
  return [...list].sort(newerFirst)[0] ?? null;
}

export function modelPath(model: string): string {
  const m = (model || DEFAULT_GEMINI_MODEL).trim().replace(/^models\//, '');
  return `${GEMINI_ORIGIN}/v1beta/models/${encodeURIComponent(m)}:generateContent`;
}

/**
 * Pedido para responder numa conversa: as últimas mensagens viram turnos user/model
 * (turnos seguidos do mesmo papel são juntados) e a conversa sempre termina com o cliente.
 */
export function buildReplyRequest(history: ChatTurn[], ai: Pick<AiSettings, 'instructions' | 'temperature'>, extraPrompt = ''): GeminiRequest {
  const turns: { role: 'user' | 'model'; parts: GeminiPart[] }[] = [];
  for (const h of history.slice(-AI_HISTORY_MESSAGES)) {
    const text = (h.text ?? '').trim();
    if (!text) continue;
    const last = turns[turns.length - 1];
    if (last && last.role === h.role) last.parts[0].text = `${last.parts[0].text}\n${text}`;
    else turns.push({ role: h.role, parts: [{ text }] });
  }
  while (turns.length && turns[0].role === 'model') turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== 'user') turns.push({ role: 'user', parts: [{ text: '(continue a conversa)' }] });
  const system = [
    'Você responde mensagens de WhatsApp em nome do usuário. Responda de forma curta, natural e no idioma de quem escreveu.',
    'Não invente preços, prazos ou dados que não estejam nas instruções. Responda só com o texto da mensagem, sem aspas.',
    ai.instructions.trim(),
    extraPrompt.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { systemInstruction: { parts: [{ text: system }] }, contents: turns, generationConfig: { temperature: clampTemp(ai.temperature), maxOutputTokens: 1024 } };
}

export function buildTranslateRequest(text: string, target: string): GeminiRequest {
  return {
    systemInstruction: { parts: [{ text: `Traduza o texto do usuário para ${target || 'português do Brasil'}. Responda somente com a tradução, mantendo emojis e quebras de linha.` }] },
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 2048 },
  };
}

export type RewriteStyle = 'improve' | 'fix' | 'formal' | 'friendly' | 'short';

const REWRITE_GOALS: Record<RewriteStyle, string> = {
  improve: 'Melhore a escrita: deixe o texto mais claro e natural, corrigindo erros, sem mudar o sentido.',
  fix: 'Corrija apenas ortografia, acentuação, pontuação e gramática. Não mude palavras que já estão certas.',
  formal: 'Reescreva num tom mais formal e profissional, mantendo o sentido.',
  friendly: 'Reescreva num tom mais simpático e próximo, mantendo o sentido.',
  short: 'Reescreva de forma mais curta e direta, mantendo as informações importantes.',
};

/** Reescrita do que o usuário digitou no campo de mensagem, antes de enviar. */
export function buildRewriteRequest(text: string, style: RewriteStyle, ai: Pick<AiSettings, 'instructions'>): GeminiRequest {
  const system = [
    'Você reescreve mensagens de WhatsApp que o próprio usuário vai enviar.',
    REWRITE_GOALS[style] ?? REWRITE_GOALS.improve,
    'Mantenha o idioma original, emojis e quebras de linha. Não responda à mensagem nem acrescente informações.',
    'Responda somente com o texto reescrito, sem aspas e sem comentários.',
    ai.instructions.trim() ? `Contexto de quem escreve (use só para o tom):\n${ai.instructions.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text }] }], generationConfig: { temperature: style === 'fix' ? 0.1 : 0.5, maxOutputTokens: 2048 } };
}

/** Transcrição de áudio: o arquivo vai junto, em base64 (dataUrl "data:audio/ogg;base64,..."). */
export function buildTranscribeRequest(dataUrl: string): GeminiRequest {
  const m = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error('bad_audio');
  const mime = m[1].split(';')[0];
  return {
    systemInstruction: { parts: [{ text: 'Transcreva o áudio exatamente como foi falado, no idioma original. Responda só com a transcrição.' }] },
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data: m[2] } }, { text: 'Transcreva este áudio.' }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 4096 },
  };
}

function clampTemp(t: number): number {
  const n = Number(t);
  return Number.isFinite(n) ? Math.max(0, Math.min(2, n)) : 0.7;
}

/** Texto da primeira resposta do Gemini, ou o motivo do erro. */
export function parseGeminiResponse(json: unknown): { ok: true; text: string } | { ok: false; error: string } {
  const j = json as {
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  };
  if (j?.error) return { ok: false, error: j.error.message || 'gemini_error' };
  if (j?.promptFeedback?.blockReason) return { ok: false, error: `blocked: ${j.promptFeedback.blockReason}` };
  const parts = j?.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  if (!text) return { ok: false, error: j?.candidates?.[0]?.finishReason ? `empty: ${j.candidates[0].finishReason}` : 'empty' };
  return { ok: true, text };
}

/* ---------- Interactions API (o caminho novo do Google) ---------- */

export const INTERACTIONS_URL = `${GEMINI_ORIGIN}/v1beta/interactions`;
export const INTERACTIONS_REVISION = '2026-05-20';

/**
 * Erros do generateContent que valem tentar de novo pela Interactions API: as chaves novas "AQ."
 * do AI Studio às vezes são recusadas no endpoint antigo, e o próprio Google indica o novo.
 */
export function shouldTryInteractions(error: string): boolean {
  return /API key not valid|ACCESS_TOKEN_TYPE_UNSUPPORTED|Interactions API|UNAUTHENTICATED/i.test(error);
}

type InteractionContent = { type: string; text?: string; data?: string; mime_type?: string };

function partToContent(p: GeminiPart): InteractionContent | null {
  if (p.text) return { type: 'text', text: p.text };
  if (p.inline_data) {
    const mime = p.inline_data.mime_type;
    const type = mime.startsWith('audio/') ? 'audio' : mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'document';
    return { type, data: p.inline_data.data, mime_type: mime };
  }
  return null;
}

/**
 * Converte o pedido do generateContent para a Interactions API. Conversa com vários turnos vira um
 * histórico em texto (Cliente/Você). Sem temperatura: os modelos 3.6+ ignoram e o Google pede para não mandar.
 */
export function toInteractionsRequest(req: GeminiRequest, model: string): Record<string, unknown> {
  const system = (req.systemInstruction?.parts ?? []).map((p) => p.text ?? '').filter(Boolean).join('\n\n');
  let input: string | InteractionContent[];
  if (req.contents.length <= 1) {
    input = (req.contents[0]?.parts ?? []).map(partToContent).filter((c): c is InteractionContent => !!c);
  } else {
    const lines = req.contents.map((c) => `${c.role === 'model' ? 'Você' : 'Cliente'}: ${c.parts.map((p) => p.text ?? '').join('\n')}`);
    input = `Histórico da conversa:\n${lines.join('\n')}\n\nEscreva só a próxima mensagem de "Você".`;
  }
  const out: Record<string, unknown> = { model: model.replace(/^models\//, ''), input };
  if (system) out.system_instruction = system;
  if (req.generationConfig?.maxOutputTokens) out.generation_config = { max_output_tokens: req.generationConfig.maxOutputTokens };
  return out;
}

export function parseInteractionsResponse(json: unknown): { ok: true; text: string } | { ok: false; error: string } {
  const j = json as {
    error?: { message?: string };
    output_text?: string;
    steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
    outputs?: { type?: string; text?: string }[];
  };
  if (j?.error) return { ok: false, error: j.error.message || 'gemini_error' };
  let text = typeof j?.output_text === 'string' ? j.output_text : '';
  if (!text && Array.isArray(j?.steps)) {
    const outs = j.steps.filter((s) => s.type === 'model_output');
    const last = outs[outs.length - 1];
    text = (last?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
  }
  if (!text && Array.isArray(j?.outputs)) text = j.outputs.filter((o) => o.type === 'text').map((o) => o.text ?? '').join('');
  text = text.trim();
  return text ? { ok: true, text } : { ok: false, error: 'empty' };
}

/** Esconde a chave para mostrar na tela: "AIza…k9Xw". */
export function maskKey(key: string): string {
  const k = (key ?? '').trim();
  if (k.length <= 8) return k ? '••••' : '';
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}
