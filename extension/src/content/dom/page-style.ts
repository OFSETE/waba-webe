// CSS aplicado à página do WhatsApp Web: desfoques de privacidade e imagem de fundo da conversa.
// Os seletores seguem a estrutura atual do WhatsApp Web e podem precisar de ajuste após atualizações.

import type { Settings } from '../../shared/types';

const BLUR = 'filter: blur(6px) !important; transition: filter .15s ease !important;';
const REVEAL = 'filter: none !important;';
// lista principal (#pane-side) e as outras listas de conversa do lado esquerdo, como Arquivadas,
// que abrem num painel à parte e são marcadas com data-ww-chatlist pelo ListMarker
const LIST = ':is(#pane-side, [data-ww-chatlist])';

export const BLUR_RULES: Record<string, string> = {
  blurNames: `
    html.ww-blur-names ${LIST} span[title], html.ww-blur-names #main header span[dir="auto"], html.ww-blur-names #main header span[title],
    html.ww-blur-names #main [data-pre-plain-text] ~ div span[dir="auto"][aria-label] { ${BLUR} }
    html.ww-blur-names ${LIST} span[title]:hover, html.ww-blur-names #main header span:hover { ${REVEAL} }`,
  blurPhotos: `
    html.ww-blur-photos ${LIST} img, html.ww-blur-photos #main header img, html.ww-blur-photos #side header img { ${BLUR} }
    html.ww-blur-photos ${LIST} img:hover, html.ww-blur-photos #main header img:hover, html.ww-blur-photos #side header img:hover { ${REVEAL} }`,
  // [data-ww-preview] é marcado por ListMarker (a segunda linha inteira: ✓✓, ícones, "Você:", texto);
  // as regras com span[dir="ltr"] ficam de reserva para a linha que ainda não foi marcada.
  blurRecent: `
    html.ww-blur-recent ${LIST} [data-ww-preview],
    html.ww-blur-recent ${LIST} [role="gridcell"] span[dir="ltr"], html.ww-blur-recent ${LIST} [role="row"] div + div span[dir="ltr"] { ${BLUR} }
    html.ww-blur-recent ${LIST} [role="row"]:hover [data-ww-preview], html.ww-blur-recent ${LIST} [role="listitem"]:hover [data-ww-preview],
    html.ww-blur-recent ${LIST} [role="row"]:hover span[dir="ltr"] { ${REVEAL} }`,
  blurConversation: `
    html.ww-blur-conv #main .message-in, html.ww-blur-conv #main .message-out { ${BLUR} }
    html.ww-blur-conv #main .message-in:hover, html.ww-blur-conv #main .message-out:hover { ${REVEAL} }`,
  blurComposer: `
    html.ww-blur-composer #main footer [contenteditable="true"] { ${BLUR} }
    html.ww-blur-composer #main footer [contenteditable="true"]:hover, html.ww-blur-composer #main footer [contenteditable="true"]:focus { ${REVEAL} }`,
};

const CLASS_OF: Record<string, string> = {
  blurNames: 'ww-blur-names',
  blurPhotos: 'ww-blur-photos',
  blurRecent: 'ww-blur-recent',
  blurConversation: 'ww-blur-conv',
  blurComposer: 'ww-blur-composer',
};

const PREVIEW_ATTR = 'data-ww-preview';
const LIST_ATTR = 'data-ww-chatlist';

/**
 * Acha, em cada conversa da lista, a segunda linha (a prévia da última mensagem) e marca o bloco
 * com PREVIEW_ATTR, para o desfoque pegar tudo: ✓✓, ícone de áudio/enquete/arquivo, duração,
 * "Você votou em:" e o texto. Não depende das classes do WhatsApp (que mudam): a partir do nome
 * do contato, sobe até o bloco cujo irmão seguinte fica abaixo dele — esse irmão é a segunda linha.
 * Fixar/silenciar/contador de não lidas (à direita) continuam visíveis quando estão num bloco à parte.
 */
class ListMarker {
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private previews = false;

  /** lists: algum desfoque da lista ligado; previews: "Prévia das mensagens na lista" ligado. */
  toggle(lists: boolean, previews: boolean): void {
    this.previews = lists && previews;
    if (!this.previews) document.querySelectorAll(`[${PREVIEW_ATTR}]`).forEach((el) => el.removeAttribute(PREVIEW_ATTR));
    if (lists && !this.observer) {
      this.observer = new MutationObserver(() => this.schedule());
      this.observer.observe(document.getElementById('app') ?? document.body, { childList: true, subtree: true, characterData: true });
    } else if (!lists && this.observer) {
      this.observer.disconnect();
      this.observer = null;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      document.querySelectorAll(`[${LIST_ATTR}]`).forEach((el) => el.removeAttribute(LIST_ATTR));
    }
    if (lists) this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.markAll();
    }, 120);
  }

  private markAll(): void {
    const lists = chatLists();
    for (const el of document.querySelectorAll<HTMLElement>(`[${LIST_ATTR}]`)) if (!lists.includes(el)) el.removeAttribute(LIST_ATTR);
    for (const list of lists) {
      if (list.id !== 'pane-side' && !list.hasAttribute(LIST_ATTR)) list.setAttribute(LIST_ATTR, '');
      if (this.previews) rowsOf(list).forEach((row) => this.markRow(row));
    }
  }

  private markRow(row: HTMLElement): void {
    const line2 = secondLine(row);
    const target = line2 ? (line2.children.length > 1 ? (line2.firstElementChild as HTMLElement) : line2) : null;
    row.querySelectorAll(`[${PREVIEW_ATTR}]`).forEach((el) => {
      if (el !== target) el.removeAttribute(PREVIEW_ATTR);
    });
    if (target && !target.hasAttribute(PREVIEW_ATTR)) target.setAttribute(PREVIEW_ATTR, '');
  }
}

function rowsOf(list: HTMLElement): HTMLElement[] {
  const rows = list.querySelectorAll<HTMLElement>('[role="row"]');
  return [...(rows.length ? rows : list.querySelectorAll<HTMLElement>('[role="listitem"]'))];
}

const ROW_SEL = '[role="row"], [role="listitem"]';

/**
 * Listas de conversa na página: os #pane-side (lista principal) e as outras listas do lado esquerdo.
 * Arquivadas, por exemplo, não tem um contêiner com role: são [role="listitem"] soltos (com o nome
 * em span[title]) dentro de divs comuns. Por isso parte das linhas e sobe até o bloco que junta
 * várias delas.
 */
function chatLists(): HTMLElement[] {
  const out: HTMLElement[] = [...document.querySelectorAll<HTMLElement>('#pane-side')];
  document.querySelectorAll<HTMLElement>('#app [role="listitem"], #app [role="row"]').forEach((row) => {
    if (row.closest('#main, #pane-side') || out.some((o) => o.contains(row))) return;
    if (!row.querySelector('span[title]')) return;
    out.push(listOf(row));
  });
  return out;
}

/** Sobe da linha até o primeiro bloco com duas ou mais linhas (ou fica no pai, se só houver uma). */
function listOf(row: HTMLElement): HTMLElement {
  let a = row.parentElement;
  for (let i = 0; a && a.id !== 'app' && i < 8; i++, a = a.parentElement) {
    if (a.querySelectorAll(ROW_SEL).length >= 2) return a;
  }
  return row.parentElement ?? row;
}

function secondLine(row: HTMLElement): HTMLElement | null {
  const name = row.querySelector<HTMLElement>('span[title]') ?? row.querySelector<HTMLElement>('span[dir="auto"]');
  if (!name) return null;
  for (let a: HTMLElement | null = name; a && a !== row; a = a.parentElement) {
    const sib = a.nextElementSibling as HTMLElement | null;
    if (!sib) continue;
    const r1 = a.getBoundingClientRect();
    const r2 = sib.getBoundingClientRect();
    if (r2.height > 0 && r2.top >= r1.bottom - 1) return sib;
  }
  return null;
}

const listMarker = new ListMarker();

let styleEl: HTMLStyleElement | null = null;
let bgEl: HTMLStyleElement | null = null;

export function applyPageStyle(s: Settings): void {
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'wabawebe-privacy';
    styleEl.textContent = Object.values(BLUR_RULES).join('\n');
    document.head.appendChild(styleEl);
  }
  const html = document.documentElement;
  for (const [key, cls] of Object.entries(CLASS_OF)) html.classList.toggle(cls, !!(s.privacy as unknown as Record<string, boolean>)[key]);
  const p = s.privacy;
  listMarker.toggle(!!(p.blurNames || p.blurPhotos || p.blurRecent), !!p.blurRecent);

  if (!bgEl) {
    bgEl = document.createElement('style');
    bgEl.id = 'wabawebe-background';
    document.head.appendChild(bgEl);
  }
  if (s.background?.dataUrl) {
    const dim = Math.max(0, Math.min(90, s.background.dim)) / 100;
    bgEl.textContent = `
      #main [data-asset-chat-background-dark], #main [data-asset-chat-background-light] { opacity: 0 !important; }
      #main .copyable-area, #main [role="application"] {
        background-image: linear-gradient(rgba(0,0,0,${dim}), rgba(0,0,0,${dim})), url("${s.background.dataUrl}") !important;
        background-size: cover !important; background-position: center !important;
      }`;
  } else bgEl.textContent = '';
}
