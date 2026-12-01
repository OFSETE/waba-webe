// Cliente de IA do content script: monta os pedidos e pede ao background para falar com o Gemini.

import { GEMINI_ORIGIN, isModelBusy, isModelUnavailable, pickFallbackModel, buildReplyRequest, buildTranscribeRequest, buildTranslateRequest, buildRewriteRequest, type RewriteStyle, type ChatTurn, type GeminiRequest, AI_HISTORY_MESSAGES } from '../../shared/ai';
import { MSG_AI_GENERATE, MSG_AI_MODELS, MSG_HAS_PERMISSION, MSG_REQUEST_PERMISSION } from '../../shared/protocol';
import { t } from '../../shared/i18n';
import type { App } from '../app';

export class AiClient {
  constructor(private app: App) {}

  get configured(): boolean {
    return !!this.app.store.settings.ai.apiKey.trim();
  }

  hasPermission(): Promise<boolean> {
    return this.app.runtime.send<boolean>({ type: MSG_HAS_PERMISSION, origin: GEMINI_ORIGIN }).catch(() => false);
  }

  requestPermission(): Promise<unknown> {
    return this.app.runtime.send({ type: MSG_REQUEST_PERMISSION, origin: GEMINI_ORIGIN });
  }

  private send(request: GeminiRequest, model?: string) {
    return this.app.runtime.send<{ ok: boolean; text?: string; error?: string }>({ type: MSG_AI_GENERATE, request, model });
  }

  async generate(request: GeminiRequest): Promise<string> {
    if (!this.configured) throw new Error(t('aiNoKey'));
    let r = await this.send(request);
    // o Google tirou o modelo do ar: troca pelo melhor disponível na conta e tenta de novo
    if (!r?.ok && r?.error && isModelUnavailable(r.error)) {
      const old = this.app.store.settings.ai.model;
      const next = pickFallbackModel(await this.models().catch(() => []), old);
      if (next) {
        this.app.store.update('settings', (s) => void (s.ai.model = next));
        this.app.ui.toast(t('aiModelSwitched', { old, next }), 'info');
        r = await this.send(request, next);
      }
    }
    // servidor do Google sobrecarregado: espera e tenta de novo; se continuar, usa outro modelo só neste pedido
    if (!r?.ok && r?.error && isModelBusy(r.error)) {
      await new Promise((res) => setTimeout(res, 2000));
      r = await this.send(request);
      if (!r?.ok && r?.error && isModelBusy(r.error)) {
        const current = this.app.store.settings.ai.model;
        const others = (await this.models().catch(() => [])).filter((m) => m.replace(/^models\//, '') !== current);
        for (let i = 0; i < 2; i++) {
          const alt = pickFallbackModel(others, current);
          if (!alt) break;
          others.splice(others.indexOf(alt), 1);
          const tryAlt = await this.send(request, alt);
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

  async models(): Promise<string[]> {
    const r = await this.app.runtime.send<{ ok: boolean; models?: string[]; error?: string }>({ type: MSG_AI_MODELS });
    if (!r?.ok) throw new Error(r?.error === 'no_permission' ? t('aiNoPermission') : r?.error || 'IA');
    return r.models ?? [];
  }

  /** Resposta para a conversa, com as últimas mensagens de texto como contexto. */
  async replyFor(chatId: string, extraPrompt = ''): Promise<string> {
    const history = await this.app.bridge.call<ChatTurn[]>('recentTexts', { chatId, count: AI_HISTORY_MESSAGES }).catch(() => []);
    return this.generate(buildReplyRequest(history, this.app.store.settings.ai, extraPrompt));
  }

  translate(text: string): Promise<string> {
    return this.generate(buildTranslateRequest(text, this.app.store.settings.ai.translateTo));
  }

  async rewrite(text: string, style: RewriteStyle): Promise<string> {
    const out = await this.generate(buildRewriteRequest(text, style, this.app.store.settings.ai));
    // o modelo às vezes devolve entre aspas
    return out.trim().replace(/^["“](.*)["”]$/s, '$1');
  }

  async transcribe(msgId: string): Promise<string> {
    const dataUrl = await this.app.bridge.call<string>('downloadMediaByKey', { id: msgId }, 120_000);
    return this.generate(buildTranscribeRequest(dataUrl));
  }

  async test(): Promise<string> {
    return this.generate({ contents: [{ role: 'user', parts: [{ text: 'Responda apenas: OK' }] }], generationConfig: { temperature: 0, maxOutputTokens: 256 } });
  }
}
