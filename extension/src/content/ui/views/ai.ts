import { t, type I18nKey } from '../../../shared/i18n';
import { DEFAULT_GEMINI_MODEL, DEFAULT_NVIDIA_MODEL, PROVIDER_ORIGIN, maskKey, normalizeNvidiaKey, pickFallbackModel, type AiProvider, type AiSettings } from '../../../shared/ai';
import { h, clear } from '../h';
import { btn, field, numInput, segmented, selectBox, textArea, textInput, toast, toggle } from '../components';
import type { App } from '../../app';
import type { View } from '../view';

const showKey: Record<AiProvider, boolean> = { gemini: false, nvidia: false };
/** Busca automática da lista de modelos: uma vez por sessão para cada IA. */
const autoLoaded: Record<AiProvider, boolean> = { gemini: false, nvidia: false };

interface ProviderCfg {
  p: AiProvider;
  title: string;
  keyLabel: I18nKey;
  keyHelp: I18nKey;
  placeholder: string;
  permLabel: I18nKey;
  getKey: (a: AiSettings) => string;
  setKey: (a: AiSettings, v: string) => void;
  getModel: (a: AiSettings) => string;
  setModel: (a: AiSettings, v: string) => void;
  defaultModel: string;
}

const PROVIDERS: ProviderCfg[] = [
  {
    p: 'gemini',
    title: 'Google Gemini',
    keyLabel: 'aiKey',
    keyHelp: 'aiKeyHelp',
    placeholder: 'AIza… / AQ.…',
    permLabel: 'aiPermission',
    getKey: (a) => a.apiKey,
    setKey: (a, v) => (a.apiKey = v),
    getModel: (a) => a.model,
    setModel: (a, v) => (a.model = v),
    defaultModel: DEFAULT_GEMINI_MODEL,
  },
  {
    p: 'nvidia',
    title: 'NVIDIA',
    keyLabel: 'aiNvidiaKey',
    keyHelp: 'aiNvidiaKeyHelp',
    placeholder: 'nvapi-…',
    permLabel: 'aiNvidiaPermission',
    getKey: (a) => a.nvidiaKey,
    setKey: (a, v) => (a.nvidiaKey = normalizeNvidiaKey(v)),
    getModel: (a) => a.nvidiaModel,
    setModel: (a, v) => (a.nvidiaModel = v),
    defaultModel: DEFAULT_NVIDIA_MODEL,
  },
];

/** Cartão de uma IA: chave, permissão do navegador, modelo e botão de teste. */
function providerCard(app: App, cfg: ProviderCfg, rerender: () => void): HTMLElement {
  const ai = app.store.settings.ai;
  const save = (fn: (a: AiSettings) => void) => app.store.update('settings', (s) => void fn(s.ai));
  const host = new URL(PROVIDER_ORIGIN[cfg.p]).host;
  const key = cfg.getKey(ai) ?? '';

  const keyInput = h('input', {
    type: showKey[cfg.p] ? 'text' : 'password',
    value: key,
    placeholder: cfg.placeholder,
    autocomplete: 'off',
    spellcheck: 'false',
    oninput: (e: Event) => save((a) => cfg.setKey(a, (e.target as HTMLInputElement).value.trim())),
  });

  const permRow = h('div', { class: 'row' });
  const refreshPerm = async () => {
    clear(permRow);
    if (await app.ai.hasPermission(cfg.p)) permRow.append(h('span', { class: 'badge ok' }, `${t('permissionOk')}: ${host}`));
    else
      permRow.append(
        h('span', { class: 'hint grow' }, t('permissionNeeded', { origin: host })),
        btn(t(cfg.permLabel), async () => {
          await app.ai.requestPermission(cfg.p);
          setTimeout(() => void refreshPerm(), 4000);
        }, { small: true, variant: 'primary' }),
      );
  };
  void refreshPerm();

  const modelBox = h('div', { class: 'stack', style: 'gap:4px' });
  let loading = false;

  /** Busca a lista de modelos (no Gemini, testando cada um) e guarda para o seletor. */
  const loadModels = async (silent: boolean) => {
    if (loading) return;
    loading = true;
    renderModel();
    if (!silent && cfg.p === 'gemini') toast(t('aiTestingModels'), 'info');
    try {
      const models = await app.ai.models(cfg.p, cfg.p === 'gemini');
      if (!models.length) {
        if (!silent) toast(t('aiNoWorkingModels'), 'error');
        return;
      }
      // o modelo salvo não funciona mais: já troca pelo melhor que funciona
      const saved = cfg.getModel(app.store.settings.ai) || cfg.defaultModel;
      const swap = cfg.p === 'gemini' && !models.includes(saved) ? pickFallbackModel(models, saved) ?? models[0] : null;
      save((x) => {
        x.modelCache = { ...(x.modelCache ?? {}), [cfg.p]: models };
        if (swap) cfg.setModel(x, swap);
      });
      if (swap) toast(t('aiModelSwitched', { old: saved, next: swap }), 'info');
      if (!silent) toast(t(cfg.p === 'gemini' ? 'aiModelsFound' : 'aiModelsListed', { n: models.length }), 'ok');
    } catch (err) {
      if (!silent) toast(`${t('error')}: ${err instanceof Error ? err.message : err}`, 'error');
    } finally {
      loading = false;
      if (modelBox.isConnected) renderModel();
    }
  };

  const renderModel = () => {
    clear(modelBox);
    const s = app.store.settings.ai;
    const current = cfg.getModel(s) || cfg.defaultModel;
    const cached = s.modelCache?.[cfg.p] ?? [];
    const list = cached.includes(current) ? cached : [current, ...cached];
    const select = selectBox(list.map((m) => ({ value: m, label: m })), current, (v) => save((x) => cfg.setModel(x, v)));
    select.style.width = '100%';
    select.disabled = loading;
    const loadBtn = btn(loading ? t('aiLoadingModels') : t('aiLoadModels'), () => void loadModels(false), { small: true, disabled: loading });
    const info = loading ? t(cfg.p === 'gemini' ? 'aiTestingModels' : 'aiLoadingModels') : cached.length ? t(cfg.p === 'gemini' ? 'aiModelsFound' : 'aiModelsListed', { n: cached.length }) : '';
    modelBox.append(h('div', { class: 'row' }, h('div', { class: 'grow', style: 'min-width:0' }, select), loadBtn));
    if (info) modelBox.append(h('div', { class: 'hint' }, info));
  };
  renderModel();
  // primeira vez (lista ainda vazia) com chave e permissão: carrega sozinho
  if (key && !(ai.modelCache?.[cfg.p]?.length) && !autoLoaded[cfg.p]) {
    autoLoaded[cfg.p] = true;
    void app.ai.hasPermission(cfg.p).then((ok) => {
      if (ok) void loadModels(true);
    });
  }

  const isMain = app.ai.provider === cfg.p;
  return h('div', { class: 'card stack', style: 'margin-top:10px' },
    h('div', { style: 'font-weight:600' }, cfg.title, isMain ? h('span', { class: 'badge ok', style: 'margin-left:8px' }, t('aiMain')) : null),
    field(t(cfg.keyLabel), h('div', { class: 'row' }, h('div', { class: 'grow' }, keyInput), btn(showKey[cfg.p] ? t('aiHideKey') : t('aiShowKey'), () => {
      showKey[cfg.p] = !showKey[cfg.p];
      rerender();
    }, { small: true, icon: 'eye' })), t(cfg.keyHelp)),
    key ? h('div', { class: 'hint' }, maskKey(key)) : null,
    permRow,
    field(t('aiModel'), modelBox),
    h('div', null, btn(t('aiTest'), async () => {
      try {
        await app.ai.test(cfg.p);
        toast(t('aiOk'), 'ok');
      } catch (e) {
        toast(`${t('error')}: ${e instanceof Error ? e.message : e}`, 'error');
      }
    }, { variant: isMain ? 'primary' : undefined, icon: 'bolt' })),
  );
}

export const aiView: View = {
  id: 'ai',
  label: 'navAi',
  icon: 'bolt',
  fields: [],
  render({ app, rerender }) {
    const ai = app.store.settings.ai;
    const save = (fn: (a: typeof ai) => void) => app.store.update('settings', (s) => void fn(s.ai));
    const hb = app.store.settings.headerButtons;
    return h(
      'div',
      null,
      h('h2', null, t('aiTitle')),
      h('p', { class: 'sub' }, t('aiHint')),
      h('div', { class: 'card stack' },
        field(t('aiProvider'), segmented<AiProvider>([
          { value: 'gemini', label: 'Google Gemini' },
          { value: 'nvidia', label: t('aiProviderNvidia') },
        ], app.ai.provider, (v) => {
          save((a) => (a.provider = v));
          rerender();
        })),
        toggle(t('aiFallback'), ai.fallback !== false, (v) => save((a) => (a.fallback = v)), t('aiFallbackHint')),
      ),
      PROVIDERS.slice().sort((a, b) => (a.p === app.ai.provider ? -1 : b.p === app.ai.provider ? 1 : 0)).map((cfg) => providerCard(app, cfg, rerender)),
      h('div', { class: 'card stack', style: 'margin-top:10px' },
        field(t('aiInstructions'), textArea(ai.instructions, (v) => save((a) => (a.instructions = v)), { rows: 5, placeholder: t('aiInstructionsHint') })),
        field(t('aiTranslateTo'), textInput(ai.translateTo, (v) => save((a) => (a.translateTo = v)))),
        field(t('aiTemperature'), numInput(ai.temperature, (v) => save((a) => (a.temperature = Math.max(0, Math.min(2, v)))), { min: 0, max: 2, step: 0.1 })),
      ),
      h('div', { class: 'card', style: 'margin-top:10px' },
        toggle(t('hb_aiSuggest'), hb.aiSuggest, (v) => app.store.update('settings', (s) => void (s.headerButtons.aiSuggest = v))),
        toggle(t('hb_translate'), hb.translate, (v) => app.store.update('settings', (s) => void (s.headerButtons.translate = v))),
        toggle(t('hb_aiRewrite'), hb.aiRewrite, (v) => app.store.update('settings', (s) => void (s.headerButtons.aiRewrite = v))),
        toggle(t('hb_transcribe'), hb.transcribe, (v) => app.store.update('settings', (s) => void (s.headerButtons.transcribe = v))),
        h('div', { class: 'hint' }, t('aiReplyHint'), ' → ', t('navAutomations')),
      ),
      h('div', { class: 'banner info', style: 'margin-top:12px' }, t('aiPrivacy')),
    );
  },
};
