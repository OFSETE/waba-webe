// Cliente de IA do content script: monta os pedidos e pede ao background para falar com o Gemini
// ou com a NVIDIA. Se a IA principal falhar, tenta a outra (quando as duas têm chave).

import { PROVIDER_ORIGIN, hasMedia, isNvidiaBadKey, isModelBusy, isModelUnavailable, pickFallbackModel, buildReplyRequest, buildTranscribeRequest, buildTranslateRequest, buildRewriteRequest, type AiProvider, type RewriteStyle, type ChatTurn, type GeminiRequest, AI_HISTORY_MESSAGES } from '../../shared/ai';
import { MSG_AI_GENERATE, MSG_AI_MODELS, MSG_HAS_PERMISSION, MSG_REQUEST_PERMISSION } from '../../shared/protocol';
import { t } from '../../shared/i18n';
import type { App } from '../app';

export const PROVIDER_NAME: Record<AiProvider, string> = { gemini: 'Gemini', nvidia: 'NVIDIA' };

const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));

export class AiClient {
  constructor(private app: App) {}

  private get ai() {
    return this.app.store.settings.ai;
  }

  get provider(): AiProvider {
    return this.ai.provider === 'nvidia' ? 'nvidia' : 'gemini';
  }

  keyOf(p: AiProvider): string {
    return ((p === 'nvidia' ? this.ai.nvidiaKey : this.ai.apiKey) ?? '').trim();
  }

  /** Alguma IA pronta para uso (a principal ou, com a troca automática ligada, a outra). */
  get configured(): boolean {
    return this.order(false).length > 0;
  }

  /** Ordem de tentativa: a principal primeiro; a outra só com a troca automática ligada. */
  private order(needsMedia: boolean): AiProvider[] {
    // áudio só o Gemini entende: usa ele mesmo se a principal for a NVIDIA
    if (needsMedia) return this.keyOf('gemini') ? ['gemini'] : [];
    const main = this.provider;
    const other: AiProvider = main === 'gemini' ? 'nvidia' : 'gemini';
    return [main, ...(this.ai.fallback !== false ? [other] : [])].filter((p) => !!this.keyOf(p));
  }

  hasPermission(p: AiProvider = this.provider): Promise<boolean> {
    return this.app.runtime.send<boolean>({ type: MSG_HAS_PERMISSION, origin: PROVIDER_ORIGIN[p] }).catch(() => false);
  }

  requestPermission(p: AiProvider = this.provider): Promise<unknown> {
    return this.app.runtime.send({ type: MSG_REQUEST_PERMISSION, origin: PROVIDER_ORIGIN[p] });
  }

  private send(request: GeminiRequest, provider: AiProvider, model?: string) {
    return this.app.runtime.send<{ ok: boolean; text?: string; error?: string }>({ type: MSG_AI_GENERATE, request, model, provider });
  }

  async generate(request: GeminiRequest): Promise<string> {
    const media = hasMedia(request);
    const order = this.order(media);
    if (!order.length) throw new Error(media && this.keyOf('nvidia') ? t('aiNvidiaNoAudio') : t('aiNoKey'));
    let lastErr: unknown = null;
    for (const p of order) {
      try {
        const text = await this.generateWith(p, request);
        if (p !== order[0]) this.app.ui.toast(t('aiUsedOther', { from: PROVIDER_NAME[order[0]], to: PROVIDER_NAME[p] }), 'info');
        return text;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  /** Uma IA só, com as recuperações dela (modelo aposentado, sobrecarga). */
  async generateWith(p: AiProvider, request: GeminiRequest): Promise<string> {
    if (!this.keyOf(p)) throw new Error(p === 'nvidia' ? t('aiNoKeyNvidia') : t('aiNoKey'));
    return p === 'nvidia' ? this.viaNvidia(request) : this.viaGemini(request);
  }

  private async viaNvidia(request: GeminiRequest): Promise<string> {
    let r = await this.send(request, 'nvidia');
    // limite grátis por minuto ou servidor ocupado: espera um pouco e tenta de novo
    if (!r?.ok && r?.error && isModelBusy(r.error)) {
      await wait(2500);
      r = await this.send(request, 'nvidia');
    }
    if (!r?.ok || !r.text) {
      if (r?.error === 'no_permission') throw new Error(t('aiNoPermissionNvidia'));
      if (r?.error === 'media_unsupported') throw new Error(t('aiNvidiaNoAudio'));
      if (r?.error && isNvidiaBadKey(r.error)) throw new Error(t('aiNvidiaBadKey'));
      if (r?.error && isModelBusy(r.error)) throw new Error(t('aiBusyNvidia'));
      throw new Error(`NVIDIA: ${r?.error || 'IA'}`);
    }
    return r.text;
  }

  private async viaGemini(request: GeminiRequest): Promise<string> {
    let r = await this.send(request, 'gemini');
    // o Google tirou o modelo do ar: troca pelo melhor disponível na conta e tenta de novo
    if (!r?.ok && r?.error && isModelUnavailable(r.error)) {
      const old = this.ai.model;
      const next = pickFallbackModel(await this.models('gemini', true).catch(() => []), old);
      if (next) {
        this.app.store.update('settings', (s) => void (s.ai.model = next));
        this.app.ui.toast(t('aiModelSwitched', { old, next }), 'info');
        r = await this.send(request, 'gemini', next);
      }
    }
    // servidor do Google sobrecarregado: espera e tenta de novo; se continuar, usa outro modelo só neste pedido
    if (!r?.ok && r?.error && isModelBusy(r.error)) {
      await wait(2000);
      r = await this.send(request, 'gemini');
      if (!r?.ok && r?.error && isModelBusy(r.error)) {
        const current = this.ai.model;
        const others = (await this.models('gemini').catch(() => [])).filter((m) => m.replace(/^models\//, '') !== current);
        for (let i = 0; i < 2; i++) {
          const alt = pickFallbackModel(others, current);
          if (!alt) break;
          others.splice(others.indexOf(alt), 1);
          const tryAlt = await this.send(request, 'gemini', alt);
          if (tryAlt?.ok && tryAlt.text) {
            this.app.ui.toast(t('aiModelBusyUsed', { model: current, alt }), 'info');
            return tryAlt.text;
          }
          if (!(tryAlt?.error && isModelBusy(tryAlt.error))) break;
        }
      }
    }
    if (!r?.ok || !r.text) {
      if (r?.error && isModelBusy(r.error)) throw new Error(t('aiBusy'));
      if (r?.error === 'no_permission') throw new Error(t('aiNoPermission'));
      throw new Error(r?.error || 'IA');
    }
    return r.text;
  }

  /** Modelos da conta. Com probe, o Gemini testa cada um e só devolve os que respondem de verdade. */
  async models(p: AiProvider = this.provider, probe = false): Promise<string[]> {
    const r = await this.app.runtime.send<{ ok: boolean; models?: string[]; error?: string }>({ type: MSG_AI_MODELS, provider: p, probe });
    if (!r?.ok) throw new Error(r?.error === 'no_permission' ? t(p === 'nvidia' ? 'aiNoPermissionNvidia' : 'aiNoPermission') : r?.error || 'IA');
    return r.models ?? [];
  }

  /** Resposta para a conversa, com as últimas mensagens de texto como contexto. */
  async replyFor(chatId: string, extraPrompt = ''): Promise<string> {
    const history = await this.app.bridge.call<ChatTurn[]>('recentTexts', { chatId, count: AI_HISTORY_MESSAGES }).catch(() => []);
    return this.generate(buildReplyRequest(history, this.ai, extraPrompt));
  }

  translate(text: string): Promise<string> {
    return this.generate(buildTranslateRequest(text, this.ai.translateTo));
  }

  async rewrite(text: string, style: RewriteStyle): Promise<string> {
    const out = await this.generate(buildRewriteRequest(text, style, this.ai));
    // o modelo às vezes devolve entre aspas
    return out.trim().replace(/^["“](.*)["”]$/s, '$1');
  }

  async transcribe(msgId: string): Promise<string> {
    const dataUrl = await this.app.bridge.call<string>('downloadMediaByKey', { id: msgId }, 120_000);
    return this.generate(buildTranscribeRequest(dataUrl));
  }

  /** Testa a chave de uma IA específica (sem trocar para a outra). */
  test(p: AiProvider = this.provider): Promise<string> {
    return this.generateWith(p, { contents: [{ role: 'user', parts: [{ text: 'Responda apenas: OK' }] }], generationConfig: { temperature: 0, maxOutputTokens: 256 } });
  }
}
