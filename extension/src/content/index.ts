// Content script em web.whatsapp.com: injeta os scripts da página e abre o painel.

import { MSG_OPEN_PANEL } from '../shared/protocol';
import { t } from '../shared/i18n';
import { PageBridge, injectPageScripts } from './bridge';
import { bootApp } from './boot';

declare global {
  interface Window {
    __wabawebeLoaded?: boolean;
  }
}

async function main(): Promise<void> {
  if (window.__wabawebeLoaded) return;
  window.__wabawebeLoaded = true;

  const bridge = new PageBridge();
  const runtime = {
    send: async <T>(msg: unknown): Promise<T> => {
      try {
        return (await chrome.runtime.sendMessage(msg)) as T;
      } catch (err) {
        // extensão recarregada/atualizada com a aba do WhatsApp aberta: este script ficou sem ligação
        // com o background e só volta a funcionar recarregando a página
        const text = err instanceof Error ? err.message : String(err);
        if (/Receiving end does not exist|context invalidated|Could not establish connection/i.test(text)) throw new Error(t('extReloaded'));
        throw err;
      }
    },
  };
  const { panel } = await bootApp(bridge, runtime, { pageDom: true });

  chrome.runtime.onMessage.addListener((msg: { type?: string }) => {
    if (msg?.type === MSG_OPEN_PANEL) panel.open();
    return false;
  });

  // No Firefox os scripts da página entram pelo manifesto (content_scripts com "world": "MAIN"),
  // porque a CSP do WhatsApp pode barrar <script src="moz-extension://...">.
  if (!__FIREFOX__) await injectPageScripts(['wa-config.js', 'vendor/wppconnect-wa.js', 'page.js']);
}

void main();
