// Botões extras no cabeçalho da conversa aberta e respostas rápidas no campo de mensagem.

import { t, type I18nKey } from '../../shared/i18n';
import type { RewriteStyle } from '../../shared/ai';
import { h, clear } from '../ui/h';
import { icon, type IconName } from '../ui/icons';
import { PANEL_CSS } from '../ui/styles';
import { popupMenu, toast } from '../ui/components';
import { isWhatsAppDark } from '../ui/panel';
import { openNewChatDialog, openSaveContactDialog } from '../ui/views/tools';
import { openTaskEditor } from '../ui/views/tasks';
import { sendTemplateToActive } from '../ui/views/templates';
import { templateSummary, resolveTemplate } from '../resolve';
import { COUNTRY_DIAL, dialCodeOf, flagOf } from '../../shared/numbers';
import { countryName } from '../ui/pickers';
import { viewDeleted } from '../ui/views/deleted';
import type { DeletedMsg } from '../../shared/types';
import type { App } from '../app';

const RESTORED_CLASS = 'wabawebe-restored';

function fmtTime(sec: number): string {
  return new Date(sec * 1000).toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const RESTORED_ATTR = 'data-ww-restored';
/** Mensagens restauradas pelo menu da própria mensagem (reaplicadas pelo HeaderButtons ao rolar). */
const restoredIds = new Set<string>();

/** Código único da mensagem: "false_5588...@c.us_3EB0ABC" → "3EB0ABC" (em grupo vem o autor depois). */
function msgKey(id: string): string {
  const parts = id.split('_');
  return parts.length >= 3 ? parts[2] : '';
}

/** Horário como o WhatsApp mostra no balão, em 24h e 12h, para comparar com o texto da tela. */
function clockForms(sec: number): string[] {
  const d = new Date(sec * 1000);
  const hh = d.getHours();
  const mm = String(d.getMinutes()).padStart(2, '0');
  const h12 = hh % 12 || 12;
  return [`${String(hh).padStart(2, '0')}:${mm}`, `${hh}:${mm}`, `${h12}:${mm}`];
}

/** Balões "Mensagem apagada" na conversa aberta que ainda não receberam conteúdo restaurado. */
const REVOKED_TEXT = /mensagem apagada|mensagem foi apagada|apagou esta mensagem|message was deleted|deleted this message|mensaje eliminado|se eliminó este mensaje/i;

/** Balão "Mensagem apagada" (o ícone muda de nome entre versões; o texto do aviso ajuda). */
function isRevokedRow(row: HTMLElement): boolean {
  if (row.querySelector('[data-icon*="recalled"]')) return true;
  const txt = (row.textContent ?? '').replace(/\s+/g, ' ').trim();
  return txt.length < 80 && REVOKED_TEXT.test(txt);
}

function revokedRows(): HTMLElement[] {
  const out: HTMLElement[] = [];
  document.querySelectorAll<HTMLElement>('#main [data-id]').forEach((row) => {
    if (isRevokedRow(row) && !out.includes(row)) out.push(row);
  });
  document.querySelectorAll<HTMLElement>('#main [data-icon="recalled"], #main [data-icon*="recalled"]').forEach((icon) => {
    const row =
      icon.closest<HTMLElement>('[data-id]') ??
      icon.closest<HTMLElement>('[role="row"]') ??
      icon.closest<HTMLElement>('.message-in, .message-out') ??
      icon.parentElement?.parentElement?.parentElement ??
      null;
    if (row && !out.includes(row)) out.push(row);
  });
  return out;
}

function rowTime(row: HTMLElement): string {
  for (const el of row.querySelectorAll<HTMLElement>('span, div')) {
    if (el.children.length) continue;
    const txt = (el.textContent ?? '').trim();
    const m = /^(\d{1,2}:\d{2})(\s?[AaPp]\.?\s?[Mm]\.?)?$/.exec(txt);
    if (m) return m[1];
  }
  return '';
}

/**
 * Linha da mensagem apagada na conversa aberta. Tenta, nesta ordem: o id completo; só o código da
 * mensagem (o meio do id muda quando o WhatsApp troca o contato de @c.us para @lid); e, por último,
 * um balão "Mensagem apagada" com o mesmo horário de envio.
 */
function rowOf(m: DeletedMsg): HTMLElement | null {
  const tagged = document.querySelector<HTMLElement>(`#main [${RESTORED_ATTR}="${CSS.escape(m.id)}"]`);
  if (tagged) return tagged;
  const exact = document.querySelector<HTMLElement>(`#main [data-id="${CSS.escape(m.id)}"]`);
  if (exact) return exact;
  const key = msgKey(m.id);
  if (key) {
    // o WhatsApp Web passou a pôr só o código da mensagem no data-id
    const byKey =
      document.querySelector<HTMLElement>(`#main [data-id="${CSS.escape(key)}"]`) ??
      document.querySelector<HTMLElement>(`#main [data-id*="${CSS.escape(`_${key}`)}"]`);
    if (byKey) return byKey;
  }
  const times = clockForms(m.t);
  return revokedRows().find((r) => !r.hasAttribute(RESTORED_ATTR) && times.includes(rowTime(r))) ?? null;
}

/** Mostra o conteúdo guardado dentro do balão da mensagem apagada. Devolve false se ela não está na tela. */
function injectRestored(m: DeletedMsg, known?: HTMLElement): boolean {
  const row = known?.isConnected ? known : rowOf(m);
  if (!row) return false;
  row.setAttribute(RESTORED_ATTR, m.id);
  if (row.querySelector(`.${RESTORED_CLASS}`)) return true;
  const bubble = row.querySelector('.message-in, .message-out') ?? row;
  const area = bubble.getBoundingClientRect();
  const r = contentRect(row);
  const outgoing = r.left + r.width / 2 > area.left + area.width / 2;
  const box = document.createElement('div');
  box.className = RESTORED_CLASS;
  box.style.cssText = 'margin-top:4px;margin-bottom:8px;padding:6px 10px;border-left:3px solid #00a884;border-radius:6px;background:rgba(0,168,132,.10);font-size:13.5px;line-height:1.4;white-space:pre-wrap;word-break:break-word;width:fit-content;max-width:min(360px,70%);box-sizing:border-box';
  // alinhado com o balão apagado: à esquerda se recebida, à direita se enviada
  if (outgoing) {
    box.style.marginLeft = 'auto';
    box.style.marginRight = `${Math.max(8, Math.round(area.right - r.right))}px`;
  } else {
    box.style.marginLeft = `${Math.max(8, Math.round(r.left - area.left))}px`;
  }
  const label = document.createElement('div');
  label.style.cssText = 'font-size:11px;font-weight:600;color:#00a884;margin-bottom:3px';
  label.textContent = `↺ ${t('restoredLabel')}`;
  box.append(label);
  const text = m.body || m.caption;
  if (text) {
    const p = document.createElement('div');
    p.textContent = text;
    box.append(p);
  }
  const url = m.mediaDataUrl;
  const mime = m.mime ?? '';
  const mediaStyle = 'display:block;max-width:100%;max-height:260px;border-radius:6px;margin-top:4px';
  if (url && (mime.startsWith('image/') || m.type === 'image' || m.type === 'sticker')) {
    const img = document.createElement('img');
    img.src = url;
    img.style.cssText = `${mediaStyle};cursor:zoom-in`;
    img.title = t('openImage');
    img.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openImageViewer(url, m.filename || `${m.type}-${m.id.slice(-8)}`);
    });
    box.append(img);
  } else if (url && (mime.startsWith('video/') || m.type === 'video')) {
    const v = document.createElement('video');
    v.src = url;
    v.controls = true;
    v.style.cssText = mediaStyle;
    box.append(v);
  } else if (url && (mime.startsWith('audio/') || m.type === 'audio' || m.type === 'ptt')) {
    box.append(audioPlayer(url));
  } else if (url) {
    const a = document.createElement('a');
    a.href = url;
    a.download = m.filename || `${m.type}-${m.id.slice(-8)}`;
    a.textContent = `⬇ ${m.filename || t('download')}`;
    a.style.cssText = 'display:inline-block;margin-top:4px;color:#00a884;font-weight:600';
    box.append(a);
  } else if (m.lat !== undefined && m.lng !== undefined) {
    const a = document.createElement('a');
    a.href = `https://maps.google.com/?q=${m.lat},${m.lng}`;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = `📍 ${m.lat}, ${m.lng}`;
    a.style.cssText = 'color:#00a884';
    box.append(a);
  } else if (!text) {
    const p = document.createElement('div');
    p.style.opacity = '.75';
    p.textContent = `[${m.type}] ${t('mediaNotKept')}`;
    box.append(p);
  }
  bubble.appendChild(box);
  return true;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgIcon(d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

const PLAY_D = 'M8 5.5v13l10.5-6.5z';
const PAUSE_D = 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z';
const SPEEDS = [1, 1.5, 2];

function fmtClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Player de áudio no jeito do WhatsApp: play/pausa, barra para arrastar, tempo e o botão de
 * velocidade que alterna 1× → 1,5× → 2× a cada clique. Sem controle de volume.
 */
function audioPlayer(url: string): HTMLElement {
  const audio = document.createElement('audio');
  audio.src = url;
  audio.preload = 'metadata';

  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;align-items:center;gap:10px;margin-top:4px;min-width:240px;max-width:340px;color:inherit';

  const play = document.createElement('button');
  play.type = 'button';
  play.style.cssText = 'flex:none;width:34px;height:34px;border:0;border-radius:50%;background:transparent;color:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0';
  play.append(svgIcon(PLAY_D));

  const mid = document.createElement('div');
  mid.style.cssText = 'flex:1;display:flex;flex-direction:column;gap:3px;min-width:0';
  const bar = document.createElement('input');
  bar.type = 'range';
  bar.min = '0';
  bar.max = '1000';
  bar.value = '0';
  bar.style.cssText = 'width:100%;margin:0;accent-color:#00a884;cursor:pointer';
  const time = document.createElement('div');
  time.style.cssText = 'font-size:11px;opacity:.75';
  time.textContent = '0:00';
  mid.append(bar, time);

  const speed = document.createElement('button');
  speed.type = 'button';
  speed.textContent = '1×';
  speed.title = 'Velocidade';
  speed.style.cssText = 'flex:none;min-width:40px;height:24px;border:0;border-radius:99px;background:rgba(127,127,127,.28);color:inherit;font:700 12px system-ui;cursor:pointer;padding:0 8px';

  let idx = 0;
  let dragging = false;
  const setIcon = () => play.replaceChildren(svgIcon(audio.paused ? PLAY_D : PAUSE_D));
  const showTime = () => {
    const d = audio.duration;
    time.textContent = audio.paused && audio.currentTime === 0 && Number.isFinite(d) ? fmtClock(d) : fmtClock(audio.currentTime);
    if (!dragging && Number.isFinite(d) && d > 0) bar.value = String(Math.round((audio.currentTime / d) * 1000));
  };

  play.addEventListener('click', (e) => {
    e.stopPropagation();
    if (audio.paused) void audio.play();
    else audio.pause();
  });
  speed.addEventListener('click', (e) => {
    e.stopPropagation();
    idx = (idx + 1) % SPEEDS.length;
    audio.playbackRate = SPEEDS[idx];
    speed.textContent = `${String(SPEEDS[idx]).replace('.', ',')}×`;
  });
  bar.addEventListener('input', () => {
    dragging = true;
    const d = audio.duration;
    if (Number.isFinite(d)) time.textContent = fmtClock((Number(bar.value) / 1000) * d);
  });
  bar.addEventListener('change', () => {
    const d = audio.duration;
    if (Number.isFinite(d)) audio.currentTime = (Number(bar.value) / 1000) * d;
    dragging = false;
  });
  bar.addEventListener('click', (e) => e.stopPropagation());
  audio.addEventListener('play', setIcon);
  audio.addEventListener('pause', setIcon);
  audio.addEventListener('timeupdate', showTime);
  audio.addEventListener('loadedmetadata', showTime);
  audio.addEventListener('ended', () => {
    audio.currentTime = 0;
    setIcon();
    showTime();
  });
  // a velocidade escolhida continua valendo ao tocar de novo
  audio.addEventListener('play', () => (audio.playbackRate = SPEEDS[idx]));

  wrap.append(play, mid, speed, audio);
  return wrap;
}

/**
 * Abre a imagem em tela cheia sobre o WhatsApp (o Firefox não deixa abrir data: numa aba nova).
 * Fecha com clique fora, no X ou com Esc; tem botão para baixar.
 */
function openImageViewer(url: string, name: string): void {
  document.getElementById('wabawebe-viewer')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'wabawebe-viewer';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.88);display:flex;align-items:center;justify-content:center;cursor:zoom-out';
  const img = document.createElement('img');
  img.src = url;
  img.style.cssText = 'max-width:94vw;max-height:88vh;object-fit:contain;border-radius:6px;box-shadow:0 8px 40px rgba(0,0,0,.6);cursor:default';
  img.addEventListener('click', (e) => e.stopPropagation());
  const bar = document.createElement('div');
  bar.style.cssText = 'position:absolute;top:14px;right:16px;display:flex;gap:10px';
  const btn = (label: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'font:600 14px system-ui;color:#fff;background:rgba(255,255,255,.14);border:0;border-radius:99px;padding:8px 14px;cursor:pointer';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  };
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  bar.append(
    btn(`⬇ ${t('download')}`, () => {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }),
    btn('✕', close),
  );
  overlay.append(img, bar);
  overlay.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
}

export class HeaderButtons {
  private host: HTMLElement | null = null;
  private bar: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Conversas em que o usuário pediu para restaurar: continua mostrando ao rolar e quando chegam novas apagadas. */
  private restoredChats = new Set<string>();
  private renderedFor: string | null = null;

  constructor(private app: App) {}

  start(): void {
    this.observer = new MutationObserver(() => this.schedule());
    const main = document.getElementById('app') ?? document.body;
    this.observer.observe(main, { childList: true, subtree: true });
    this.app.store.subscribe((f) => {
      if (f === 'settings' || f === 'deleted' || f === '*') {
        this.ensure();
        this.render();
        this.reapply();
      }
    });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ensure();
      this.reapply();
    }, 400);
  }

  /** O botão aparece mesmo com "Guardar mensagens recebidas" desligado; aí o clique explica e abre Removidas. */
  private restoreOn(): boolean {
    return this.app.store.settings.headerButtons.restoreDeleted;
  }

  private deletedHere(): DeletedMsg[] {
    const id = this.chatId();
    return id ? this.app.store.data.deleted.filter((d) => d.chatId === id) : [];
  }

  /** O WhatsApp recria as linhas ao rolar; recoloca o conteúdo restaurado nas que voltaram. */
  private reapply(): void {
    const id = this.chatId();
    if (!id) return;
    const whole = this.restoredChats.has(id) && this.restoreOn();
    for (const m of [...this.deletedHere()].sort((a, b) => a.t - b.t)) if (whole || restoredIds.has(m.id)) injectRestored(m);
  }

  private restoreHere(e: MouseEvent): void {
    const id = this.chatId();
    if (!id) return;
    if (!this.app.store.settings.antiDelete.enabled) {
      toast(t('restoreNeedsAntiDelete'));
      this.app.ui.openPanel('deleted');
      return;
    }
    const list = this.deletedHere();
    if (!list.length) {
      toast(t('noDeletedInChat'));
      return;
    }
    this.restoredChats.add(id);
    // as mais antigas primeiro, para que balões com o mesmo horário recebam a mensagem certa
    const offScreen = [...list].sort((a, b) => a.t - b.t).filter((m) => !injectRestored(m));
    const shown = list.length - offScreen.length;
    if (shown) toast(t('restoredInChat', { n: shown }), 'ok');
    else toast(t('restoredNoneVisible'));
    if (offScreen.length)
      popupMenu(e.clientX - 200, e.clientY + 12, offScreen.map((m) => ({
        label: `${m.senderName || m.chatName} · ${fmtTime(m.t)}`,
        sub: `${(m.body || m.caption || `[${m.type}]`).slice(0, 60)} — ${t('restoredOffScreen')}`,
        onClick: () => {
          this.app.ui.openPanel('deleted');
          viewDeleted(this.app, m);
        },
      })));
  }

  private anyEnabled(): boolean {
    const hb = this.app.store.settings.headerButtons;
    return hb.readUnread || hb.pin || hb.quickLabel || hb.saveContact || hb.sendTemplate || hb.addTask || hb.like || hb.chatInfo || hb.aiSuggest || hb.newChat || hb.runAutomation || this.restoreOn();
  }

  private ensure(): void {
    // nada ligado: não coloca nada dentro do WhatsApp
    if (!this.anyEnabled()) {
      this.host?.remove();
      this.host = null;
      this.bar = null;
      return;
    }
    const header = document.querySelector('#main header');
    if (!header) return;
    if (this.host && header.contains(this.host)) {
      // trocou de conversa sem o WhatsApp recriar o cabeçalho: atualiza o contador
      if (this.renderedFor !== this.chatId()) this.render();
      return;
    }
    this.host = h('div', { id: 'wabawebe-header', style: 'display:flex;align-items:center;margin:0 4px;flex-shrink:0' });
    const shadow = this.host.attachShadow({ mode: 'open' });
    shadow.append(h('style', null, PANEL_CSS));
    this.bar = h('div', { class: 'hbar' });
    shadow.append(this.bar);
    // fica antes dos botões nativos (último bloco do cabeçalho)
    const last = header.lastElementChild;
    if (last) header.insertBefore(this.host, last);
    else header.appendChild(this.host);
    this.render();
  }

  private chatId(): string | null {
    return this.app.activeChatId;
  }

  private render(): void {
    if (!this.bar) return;
    clear(this.bar);
    this.renderedFor = this.chatId();
    this.bar.classList.toggle('dark', isWhatsAppDark());
    const hb = this.app.store.settings.headerButtons;
    const add = (on: boolean, ic: IconName, title: string, fn: (e: MouseEvent) => void) => {
      if (on) this.bar!.append(h('button', { title, onclick: fn }, icon(ic, 19)));
    };
    if (this.restoreOn()) {
      const n = this.deletedHere().length;
      this.bar.append(
        h('button', { title: n ? `${t('hbRestoreDeleted')} (${n})` : t('hbRestoreDeleted'), style: 'position:relative', onclick: (e: MouseEvent) => this.restoreHere(e) },
          icon('restore', 19),
          n ? h('span', { style: 'position:absolute;top:1px;right:0;min-width:15px;height:15px;padding:0 3px;box-sizing:border-box;border-radius:99px;background:#00a884;color:#fff;font:700 10px/15px system-ui;text-align:center' }, n > 99 ? '99+' : String(n)) : null,
        ),
      );
    }
    const call = (method: string, params: unknown) =>
      this.app.bridge.call(method, params).then(() => toast(t('done'), 'ok')).catch((e) => toast(`${t('error')}: ${e instanceof Error ? e.message : e}`, 'error'));
    add(hb.readUnread, 'readToggle', `${t('hbMarkRead')} / ${t('hbMarkUnread')}`, () => {
      const id = this.chatId();
      if (id) void call('chatAction', { chatId: id, action: 'toggleRead' });
    });
    add(hb.pin, 'pin', t('hbPin'), () => {
      // como a referência (toggleActiveChatPin): fixa só neste navegador, sem o limite de 3 do WhatsApp
      const id = this.chatId();
      if (!id || !this.app.localPins) return;
      const on = this.app.localPins.toggle(id);
      toast(on ? t('pinnedLocal') : t('unpinnedLocal'), 'ok');
    });
    add(hb.newChat, 'chat', t('newChat'), () => openNewChatDialog(this.app));
    add(hb.runAutomation, 'automations', t('runNow'), (e) => {
      const id = this.chatId();
      if (!id) return;
      popupMenu(e.clientX - 200, e.clientY + 12, this.app.store.data.automations.map((a) => ({
        label: a.name,
        sub: a.enabled ? t('enabled') : t('disabled'),
        onClick: () => void this.app.runAutomationNow(a, id).then(() => toast(t('done'), 'ok')).catch((err) => toast(String(err), 'error')),
      })), t('empty'));
    });
    add(hb.quickLabel, 'label', t('hbLabel'), async (e) => {
      const id = this.chatId();
      if (!id) return;
      await this.app.dir.refresh(true).catch(() => null);
      const info = await this.app.contactCtx(id);
      popupMenu(e.clientX, e.clientY + 12, this.app.dir.labels.map((l) => {
        const has = info.labels.includes(l.id);
        return { label: `${has ? '✓ ' : ''}${l.name}`, onClick: () => void call('labelChats', { chatIds: [id], add: has ? [] : [l.id], remove: has ? [l.id] : [] }) };
      }), t('noLabels'));
    });
    add(hb.saveContact, 'userPlus', t('hbSave'), () => {
      this.app.ui.openPanel();
      void openSaveContactDialog(this.app, this.chatId() ?? undefined);
    });
    add(hb.sendTemplate, 'templates', t('hbTemplate'), (e) => {
      popupMenu(e.clientX, e.clientY + 12, this.app.store.data.templates.map((tpl) => ({ label: tpl.name, sub: templateSummary(tpl), onClick: () => void sendTemplateToActive(this.app, tpl) })), t('needTemplates'));
    });
    add(hb.addTask, 'tasks', t('hbTask'), () => {
      this.app.ui.openPanel('tasks');
      void openTaskEditor(this.app, undefined, this.chatId() ?? undefined);
    });
    add(hb.like, 'like', t('hbLike'), () => {
      const id = this.chatId();
      if (id) void call('chatAction', { chatId: id, action: 'like' });
    });
    add(hb.chatInfo, 'info', t('hbChatInfo'), async (e) => {
      const id = this.chatId();
      if (!id) return;
      await this.app.dir.refresh().catch(() => null);
      const info = await this.app.contactCtx(id);
      const code = dialCodeOf(info.phone);
      const isos = code ? Object.entries(COUNTRY_DIAL).filter(([, d]) => d === code).map(([iso]) => iso) : [];
      const entries = [
        { label: `${t('chatInfoNumber')}: ${info.phone ? `+${info.phone}` : '—'}`, onClick: () => void navigator.clipboard.writeText(info.phone) },
        { label: `${t('chatInfoCountry')}: ${isos.length ? isos.map((i) => `${flagOf(i)} ${countryName(i)}`).join(' / ') : '—'}`, onClick: () => undefined },
        { label: `${t('chatInfoSaved')}: ${info.isMyContact ? t('yes') : t('no')}`, sub: info.name || info.pushname, onClick: () => undefined },
        { label: `${t('chatInfoLabels')}: ${info.labels.map((l) => this.app.dir.labelName(l)).join(', ') || '—'}`, onClick: () => undefined },
      ];
      popupMenu(e.clientX - 200, e.clientY + 12, entries);
    });
    add(hb.aiSuggest, 'bolt', t('aiSuggest'), async () => {
      const id = this.chatId();
      if (!id) return;
      toast(t('aiWorking'));
      try {
        const text = await this.app.ai.replyFor(id);
        await this.app.bridge.call('setInputText', { text });
        toast(t('aiSuggested'), 'ok');
      } catch (err) {
        toast(`${t('error')}: ${err instanceof Error ? err.message : err}`, 'error');
      }
    });
  }
}

/**
 * Botões "Traduzir" e "Transcrever" que aparecem ao passar o mouse numa mensagem (como os da
 * referência, bootstrap.min.js 0x17df5). O resultado aparece embaixo da própria mensagem.
 */
export class MessageAiButtons {
  private host: HTMLElement;
  private bar: HTMLElement;
  private current: HTMLElement | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private overHost = false;
  private frame = 0;
  private lastMove: MouseEvent | null = null;

  constructor(private app: App) {
    this.host = h('div', { id: 'wabawebe-msgai', style: 'position:fixed;z-index:2147482998;display:none' });
    const shadow = this.host.attachShadow({ mode: 'open' });
    shadow.append(h('style', null, PANEL_CSS));
    this.bar = h('div', { class: 'root' });
    shadow.append(this.bar);
    this.host.addEventListener('mouseenter', () => {
      this.overHost = true;
      this.cancelHide();
    });
    this.host.addEventListener('mouseleave', () => {
      this.overHost = false;
      this.scheduleHide();
    });
  }

  start(): void {
    document.body.appendChild(this.host);
    // só conta com o mouse em cima do balão (a linha do WhatsApp ocupa a largura toda da conversa)
    document.addEventListener(
      'mousemove',
      (e) => {
        this.lastMove = e;
        if (!this.frame)
          this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            if (this.lastMove) this.onMove(this.lastMove);
          });
      },
      true,
    );
  }

  private onMove(e: MouseEvent): void {
    if (this.overHost) return;
    const row = (e.target as HTMLElement | null)?.closest?.('#main [data-id]') as HTMLElement | null;
    const r = row ? contentRect(row) : null;
    const pad = 4;
    const inside = !!r && e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
    if (row && inside) this.onOver(row);
    else if (this.current) this.scheduleHide();
  }

  /** Começa a contar para esconder uma vez só (mexer o mouse fora do balão não adia o sumiço). */
  private scheduleHide(): void {
    if (this.hideTimer) return;
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.host.style.display = 'none';
      this.current = null;
    }, 250);
  }

  private cancelHide(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private onOver(row: HTMLElement): void {
    // Traduzir/Transcrever ficam só no menu da mensagem do WhatsApp (MessageMenuItems);
    // aqui sobra o "Restaurar" das mensagens apagadas que foram guardadas
    const restoreOn = this.app.store.settings.antiDelete.enabled && this.app.store.data.deleted.length > 0;
    if (!restoreOn) return;
    if (row === this.current) {
      this.cancelHide();
      return;
    }
    // data-id: id completo (versões antigas) ou só o código da mensagem (atual); a página aceita os dois
    const id = row.getAttribute('data-id') ?? '';
    if (!id || (id.includes('@') && !/@(c\.us|g\.us|lid)/.test(id))) return;
    this.current = row;
    this.cancelHide();
    clear(this.bar);
    const box = h('div', { class: 'hbar', style: 'background:var(--bg);border:1px solid var(--line);border-radius:99px;box-shadow:var(--shadow);padding:2px' });
    // mensagem apagada que foi guardada: "Restaurar" mostra o conteúdo ali mesmo (e baixa a mídia),
    // como o botão de restaurar da referência
    const deleted = restoreOn ? this.app.store.data.deleted.find((d) => d.id === id || msgKey(d.id) === id) : undefined;
    if (deleted)
      box.append(
        h('button', {
          title: t('restoreHere'),
          style: 'width:auto;padding:0 10px;border-radius:99px;font:600 12px system-ui;color:var(--fg)',
          onclick: () => {
            this.showResult(row, deleted.body || deleted.caption || `[${deleted.type}]`);
            if (deleted.mediaDataUrl) {
              const a = document.createElement('a');
              a.href = deleted.mediaDataUrl;
              a.download = deleted.filename || `${deleted.type}-${deleted.id.slice(-8)}`;
              document.body.appendChild(a);
              a.click();
              a.remove();
            }
          },
        }, t('restoreHere')),
      );
    if (!box.children.length) return;
    this.bar.append(box);
    // encosta no canto de cima do balão (a linha do WhatsApp ocupa a largura toda da conversa)
    const r = contentRect(row);
    this.host.style.visibility = 'hidden';
    this.host.style.display = 'block';
    const w = this.host.getBoundingClientRect().width || 180;
    const outgoing = r.left + r.width / 2 > row.getBoundingClientRect().left + row.getBoundingClientRect().width / 2;
    const left = outgoing ? r.left - w + 24 : r.right - 24;
    this.host.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
    this.host.style.top = `${Math.max(8, r.top - 16)}px`;
    this.host.style.visibility = 'visible';
  }

  private showResult(row: HTMLElement, text: string): void {
    showAiResult(row, text);
  }
}

/** Balão de áudio/mensagem de voz (o WhatsApp não marca o tipo no DOM; vale o que der para ver). */
function looksLikeAudio(row: HTMLElement): boolean {
  return !!row.querySelector('audio, [data-icon*="audio"], [data-icon*="ptt"], [aria-label*="áudio" i], [aria-label*="voz" i], [aria-label*="voice" i], [role="slider"]');
}

/** Mostra o resultado da IA logo abaixo do conteúdo da mensagem. */
function showAiResult(row: HTMLElement, text: string): void {
  row.querySelector('.wabawebe-ai-result')?.remove();
  const bubble = row.querySelector('.message-in, .message-out') ?? row;
  const box = bubble.getBoundingClientRect();
  const r = contentRect(row);
  const outgoing = r.left + r.width / 2 > box.left + box.width / 2;
  const div = document.createElement('div');
  div.className = 'wabawebe-ai-result';
  div.style.cssText =
    'font-size:13px;line-height:1.45;padding:7px 11px;margin-top:4px;margin-bottom:8px;width:fit-content;max-width:min(520px,70%);border-left:3px solid #00a884;border-radius:6px;background:rgba(0,168,132,.10);white-space:pre-wrap;word-break:break-word;box-sizing:border-box';
  // alinha com o balão: à esquerda para mensagens recebidas, à direita para as enviadas
  if (outgoing) {
    div.style.marginLeft = 'auto';
    div.style.marginRight = `${Math.max(8, Math.round(box.right - r.right))}px`;
  } else {
    div.style.marginLeft = `${Math.max(8, Math.round(r.left - box.left))}px`;
  }
  div.textContent = `✨ ${text}`;
  bubble.appendChild(div);
}

/** Retângulo do que aparece de fato na linha (o balão), ignorando a largura vazia da linha. */
function contentRect(row: HTMLElement): DOMRect {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const el of row.querySelectorAll<HTMLElement>('*')) {
    if (el.closest('.wabawebe-ai-result, .wabawebe-restored')) continue;
    if (el.children.length && !(el instanceof SVGElement) && el.tagName !== 'IMG') continue;
    const x = el.getBoundingClientRect();
    if (x.width < 1 || x.height < 1) continue;
    l = Math.min(l, x.left);
    t = Math.min(t, x.top);
    r = Math.max(r, x.right);
    b = Math.max(b, x.bottom);
  }
  return l === Infinity ? row.getBoundingClientRect() : new DOMRect(l, t, r - l, b - t);
}

/**
 * Coloca "Traduzir" e "Transcrever" no menu da mensagem do próprio WhatsApp (Responder, Reagir...).
 * O menu é um [role="menu"] com cada opção num button[role="menuitem"] (dentro de um div próprio).
 * Depois de um clique num balão, procura o menu aberto e acha a lista que junta os itens. O item
 * novo é uma cópia de um item do WhatsApp, para ficar com a mesma aparência.
 */
export class MessageMenuItems {
  private lastRow: HTMLElement | null = null;
  private lastAt = 0;

  constructor(private app: App) {}

  start(): void {
    const remember = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest?.('#main')) return;
      const me = e as MouseEvent;
      const row = rowAtY(me.clientY) ?? (target.closest('#main [data-id]') as HTMLElement | null);
      if (row) {
        this.lastRow = row;
        this.lastAt = Date.now();
      }
    };
    for (const ev of ['pointerdown', 'mousedown', 'contextmenu']) document.addEventListener(ev, remember, true);
    new MutationObserver(() => {
      if (!this.lastRow || Date.now() - this.lastAt > 4000) return;
      const s = this.app.store.settings;
      if (!s.headerButtons.translate && !s.headerButtons.transcribe && !s.antiDelete.enabled && !this.app.store.data.deleted.length) return;
      document.querySelectorAll<HTMLElement>('[role="menu"]').forEach((menu) => this.tryMenu(menu));
    }).observe(document.body, { childList: true, subtree: true });
  }

  private tryMenu(menu: HTMLElement): void {
    if (menu.closest('#pane-side, #wabawebe-root')) return;
    const list = findMenuList(menu);
    const row = this.lastRow!;
    const id = row.getAttribute('data-id') ?? '';
    if (!list || !id || list.getAttribute('data-ww-filled') === id) return;
    // se o WhatsApp reaproveitar o menu para outra mensagem, tira os itens da anterior
    list.querySelectorAll('[data-ww-menu]').forEach((x) => x.remove());
    list.setAttribute('data-ww-filled', id);
    void this.fill(list, row, id);
  }

  private async fill(list: HTMLElement, row: HTMLElement, id: string): Promise<void> {
    const hb = this.app.store.settings.headerButtons;
    const info = await this.app.bridge.call<{ type: string; text: string } | null>('messageInfo', { id }, 1500).catch(() => null);
    if (!list.isConnected || list.querySelector('[data-ww-menu]')) return;
    const items: HTMLElement[] = [];
    // mensagem apagada: "Restaurar" mostra o conteúdo guardado dentro do próprio balão
    const revoked = info?.type === 'revoked' || isRevokedRow(row);
    const saved = this.savedFor(row, id, revoked);
    if (saved || revoked) {
      items.push(
        this.item(list, t('restoreHere'), 'restore', () => {
          if (!saved) {
            toast(this.app.store.settings.antiDelete.enabled ? t('restoreNotSaved') : t('restoreNeedsAntiDelete'));
            return;
          }
          restoredIds.add(saved.id);
          if (!injectRestored(saved, row)) toast(t('restoredNoneVisible'));
        }),
      );
    } else {
      const audio = info ? info.type === 'ptt' || info.type === 'audio' : looksLikeAudio(row);
      const hasText = info ? !!info.text.trim() : !audio;
      const ai = (run: () => Promise<string>) => async () => {
        toast(t('aiWorking'));
        try {
          const text = await run();
          const target = row.isConnected ? row : document.querySelector<HTMLElement>(`#main [data-id="${CSS.escape(id)}"]`);
          if (target) showAiResult(target, text);
        } catch (err) {
          toast(`${t('error')}: ${err instanceof Error ? err.message : err}`, 'error');
        }
      };
      if (hb.transcribe && audio) items.push(this.item(list, t('aiTranscribe'), 'mic', ai(() => this.app.ai.transcribe(id))));
      if (hb.translate && hasText)
        items.push(
          this.item(list, t('aiTranslate'), 'translate', ai(async () => {
            const txt = info?.text || (await this.app.bridge.call<{ text: string } | null>('messageInfo', { id }))?.text || '';
            if (!txt.trim()) throw new Error(t('empty'));
            return this.app.ai.translate(txt);
          })),
        );
    }
    if (!items.length) return;
    // logo depois do primeiro item (ex.: Responder); num menu com um item só, depois dele
    const after = list.children[1] ?? null;
    for (const it of items) list.insertBefore(it, after);
  }

  /**
   * Mensagem guardada que corresponde a este balão: pelo código (data-id) e, se não bater — o balão
   * apagado pode ganhar outro código —, pela conversa aberta + horário de envio mostrado no balão.
   */
  private savedFor(row: HTMLElement, id: string, revoked: boolean): DeletedMsg | undefined {
    const all = this.app.store.data.deleted;
    const byId = all.find((d) => d.id === id || msgKey(d.id) === id);
    if (byId || !revoked) return byId;
    const chat = this.app.activeChatId;
    const shown = rowTime(row);
    if (!shown) return undefined;
    const here = all.filter((d) => !chat || d.chatId === chat).filter((d) => clockForms(d.t).includes(shown));
    if (here.length <= 1) return here[0];
    // mais de uma no mesmo minuto: a mesma posição entre os balões apagados com esse horário
    const same = revokedRows().filter((r) => rowTime(r) === shown);
    const pos = Math.max(0, same.indexOf(row));
    return [...here].sort((a, b) => a.t - b.t)[Math.min(pos, here.length - 1)];
  }

  private item(list: HTMLElement, label: string, ic: IconName, onPick: () => void | Promise<void>): HTMLElement {
    const model = ([...list.children] as HTMLElement[]).find((k) => k.querySelector('[role="menuitem"], svg')) ?? (list.children[0] as HTMLElement);
    const el = model.cloneNode(true) as HTMLElement;
    el.setAttribute('data-ww-menu', '');
    el.removeAttribute('id');
    el.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    // texto: troca o primeiro trecho de texto e apaga os outros
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let first = true;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      // o svg do WhatsApp tem um <title> escondido ("ic-reply"): não é o rótulo
      if (!(n.textContent ?? '').trim() || n.parentElement?.closest('svg')) continue;
      n.textContent = first ? label : '';
      first = false;
    }
    if (first) el.append(label);
    // ícone: troca o svg do WhatsApp pelo nosso, no mesmo tamanho
    const svg = el.querySelector('svg');
    if (svg) {
      const size = Math.round(svg.getBoundingClientRect().width) || Number(svg.getAttribute('width')) || 20;
      const mine = icon(ic, size).firstElementChild;
      if (mine) svg.replaceWith(mine);
    }
    el.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        // fecha o menu do WhatsApp
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        void onPick();
      },
      true,
    );
    return el;
  }
}

/**
 * Mensagem na altura do clique. Com mensagens seguidas da mesma pessoa, subir pela estrutura a
 * partir do elemento clicado (closest) pode cair na vizinha; a posição na tela não engana.
 * Entre as que cobrem essa altura, fica a menor (a mais interna).
 */
function rowAtY(y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestH = Infinity;
  for (const row of document.querySelectorAll<HTMLElement>('#main [data-id]')) {
    const r = row.getBoundingClientRect();
    if (r.height < 1 || y < r.top || y > r.bottom) continue;
    if (r.height < bestH) {
      best = row;
      bestH = r.height;
    }
  }
  return best;
}

/**
 * Lista de opções de um menu: sobe do primeiro [role="menuitem"] até o bloco que junta 4+ itens.
 * Sem menuitem, cai no jeito genérico (bloco com 4+ filhos curtos que têm ícone).
 */
function findMenuList(root: HTMLElement): HTMLElement | null {
  const item = root.querySelector<HTMLElement>('[role="menuitem"]');
  if (item) {
    const total = root.querySelectorAll('[role="menuitem"]').length;
    for (let a = item.parentElement; a && a !== root.parentElement; a = a.parentElement) {
      // pula os invólucros de um filho só (div > button[role=menuitem])
      if (a.children.length === 1 && a !== root) continue;
      const withItem = [...a.children].filter((k) => k.matches('[role="menuitem"]') || k.querySelector('[role="menuitem"]'));
      if (withItem.length >= Math.min(total, 4)) return a;
    }
  }
  const cands = [root, ...root.querySelectorAll<HTMLElement>('ul, ol, div')];
  for (const el of cands) {
    const kids = [...el.children] as HTMLElement[];
    if (kids.length < 4 || kids.length > 16) continue;
    const ok = kids.filter((k) => {
      const txt = (k.textContent ?? '').trim();
      return !!k.querySelector('svg') && txt.length > 0 && txt.length < 40;
    });
    if (ok.length >= 4 && ok.length >= kids.length - 2) return el;
  }
  return null;
}

/**
 * Barra de respostas rápidas acima do campo de mensagem (como a referência, bootstrap.min.js 0x9bcf):
 * um botão por modelo marcado como resposta rápida; o que não cabe vai para "Mais", com busca.
 * Clicar envia o modelo na conversa aberta; o botão fica destacado por 2 s.
 */
export class QuickReplyBar {
  private host: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private resize: ResizeObserver | null = null;

  constructor(private app: App) {}

  start(): void {
    new MutationObserver(() => this.schedule()).observe(document.getElementById('app') ?? document.body, { childList: true, subtree: true });
    this.app.store.subscribe((f) => {
      if (f === 'settings' || f === 'templates' || f === '*') {
        this.host?.remove();
        this.host = null;
        this.schedule();
      }
    });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ensure();
    }, 400);
  }

  private ensure(): void {
    const footer = document.querySelector('#main footer');
    const items = this.app.store.data.templates.filter((x) => x.quick);
    if (!footer || !this.app.store.settings.quickReplies || !items.length) {
      if (this.host && !footer?.contains(this.host)) this.host = null;
      if (!this.app.store.settings.quickReplies || !items.length) this.host?.remove();
      return;
    }
    if (this.host && footer.contains(this.host)) return;
    this.host = h('div', { id: 'wabawebe-quickbar', style: 'display:block;width:100%' });
    const shadow = this.host.attachShadow({ mode: 'open' });
    shadow.append(h('style', null, PANEL_CSS));
    const root = h('div', { class: `root ${isWhatsAppDark() ? 'dark' : ''}` });
    const bar = h('div', { class: 'qbar' });
    const moreList = h('div', { class: 'qmore-items' });
    const search = h('input', { type: 'search', placeholder: t('search') }) as HTMLInputElement;
    const menu = h('div', { class: 'qmore-menu' }, h('div', { style: 'padding:6px' }, search), moreList);
    const moreBtn = h('button', { class: 'qpill qmore-btn', type: 'button' }, t('showMore'), ' ▾');
    const moreWrap = h('div', { class: 'qmore' }, moreBtn, menu);
    moreBtn.addEventListener('click', () => {
      menu.classList.toggle('open');
      if (menu.classList.contains('open')) setTimeout(() => search.focus(), 0);
    });
    const filter = () => {
      const q = search.value.trim().toLowerCase();
      moreList.querySelectorAll<HTMLElement>('.qpill').forEach((p) => (p.style.display = !q || (p.textContent ?? '').toLowerCase().includes(q) ? '' : 'none'));
    };
    search.addEventListener('input', filter);
    const pills = items.map((tpl) => {
      const p = h('button', { class: 'qpill', type: 'button', title: templateSummary(tpl) }, tpl.name);
      p.addEventListener('click', () => {
        p.classList.add('active');
        setTimeout(() => p.classList.remove('active'), 2000);
        menu.classList.remove('open');
        void sendTemplateToActive(this.app, tpl);
      });
      return p;
    });
    bar.append(...pills, moreWrap);
    root.append(bar);
    shadow.append(root);
    footer.prepend(this.host);

    // distribui: o que cabe fica na barra, o resto vai para "Mais"
    const layout = () => {
      pills.forEach((p) => bar.insertBefore(p, moreWrap));
      moreWrap.style.display = '';
      const avail = bar.clientWidth - moreBtn.getBoundingClientRect().width - 16;
      let used = 0;
      for (const p of pills) {
        const w = p.getBoundingClientRect().width + 6;
        if (used + w <= avail) used += w;
        else moreList.appendChild(p);
      }
      moreWrap.style.display = moreList.children.length ? '' : 'none';
      filter();
    };
    this.resize?.disconnect();
    this.resize = new ResizeObserver(() => layout());
    this.resize.observe(bar);
    layout();
  }
}

const REWRITE_STYLES: { style: RewriteStyle; label: I18nKey }[] = [
  { style: 'improve', label: 'aiRewriteImprove' },
  { style: 'fix', label: 'aiRewriteFix' },
  { style: 'formal', label: 'aiRewriteFormal' },
  { style: 'friendly', label: 'aiRewriteFriendly' },
  { style: 'short', label: 'aiRewriteShort' },
];

/**
 * Botão de IA no fim do campo de mensagem: abre as opções de reescrita (melhorar, corrigir, mais
 * formal...) e troca o texto digitado pelo da IA. Fica dentro do próprio campo, ao lado do relógio.
 */
export class AiRewriteButton {
  private btn: HTMLButtonElement | null = null;
  private resize: ResizeObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  /** Para desfazer: texto antes e depois da última reescrita. */
  private last: { before: string; after: string } | null = null;

  constructor(private app: App) {}

  start(): void {
    new MutationObserver(() => this.schedule()).observe(document.getElementById('app') ?? document.body, { childList: true, subtree: true });
    this.app.store.subscribe((f) => {
      if (f === 'settings' || f === '*') this.schedule();
    });
    this.schedule();
  }

  private get enabled(): boolean {
    return !!this.app.store.settings.headerButtons.aiRewrite && this.app.ai.configured;
  }

  private composer(): HTMLElement | null {
    return document.querySelector<HTMLElement>('#main footer [contenteditable="true"]');
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ensure();
    }, 300);
  }

  private remove(): void {
    const box = this.btn?.parentElement?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (box) box.style.paddingRight = '';
    this.btn?.remove();
    this.btn = null;
    this.resize?.disconnect();
    this.resize = null;
  }

  /**
   * Mesma altura do ícone do WhatsApp logo à direita do campo (relógio/enviar): quando o texto
   * ganha várias linhas, aqueles ícones descem junto com a última linha, e o nosso acompanha.
   */
  private place(): void {
    const b = this.btn;
    const host = b?.parentElement;
    const footer = host?.closest('footer');
    if (!b || !host || !footer) return;
    const hr = host.getBoundingClientRect();
    let ref: DOMRect | null = null;
    for (const el of footer.querySelectorAll<HTMLElement>('button, [role="button"]')) {
      if (el === b || host.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.left < hr.right - 4) continue;
      if (!ref || r.left < ref.left) ref = r;
    }
    if (ref) {
      b.style.top = `${Math.round(ref.top + ref.height / 2 - hr.top - 15)}px`;
      b.style.bottom = '';
    } else {
      b.style.top = '';
      b.style.bottom = '4px';
    }
  }

  private ensure(): void {
    const box = this.composer();
    if (!box || !this.enabled) return this.remove();
    const host = box.parentElement;
    if (!host) return;
    if (this.btn && this.btn.parentElement === host) return this.place();
    this.remove();
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    // espaço para o texto não passar por baixo do botão
    box.style.paddingRight = '34px';

    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'wabawebe-ai-rewrite';
    b.title = t('aiRewrite');
    b.setAttribute('aria-label', t('aiRewrite'));
    b.style.cssText = 'position:absolute;right:2px;z-index:2;width:30px;height:30px;padding:0;border:0;border-radius:50%;background:transparent;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--icon, #8696a0)';
    b.append(icon('sparkle', 22));
    b.addEventListener('mouseenter', () => (b.style.background = 'rgba(127,127,127,.18)'));
    b.addEventListener('mouseleave', () => (b.style.background = 'transparent'));
    // não tira o foco do campo de mensagem
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openMenu(b);
    });
    host.append(b);
    this.btn = b;
    this.resize = new ResizeObserver(() => this.place());
    this.resize.observe(host);
    this.resize.observe(box);
    this.place();
  }

  private text(): string {
    return (this.composer()?.innerText ?? '').replace(/\n+$/, '');
  }

  private openMenu(b: HTMLButtonElement): void {
    if (this.busy) return;
    const current = this.text();
    const entries: { label: string; onClick: () => void }[] = [];
    if (this.last && current.trim() === this.last.after.trim()) {
      const before = this.last.before;
      entries.push({ label: `↶ ${t('aiRewriteUndo')}`, onClick: () => void this.put(before).then(() => (this.last = null)) });
    }
    for (const s of REWRITE_STYLES) entries.push({ label: t(s.label), onClick: () => void this.rewrite(s.style) });
    const r = b.getBoundingClientRect();
    popupMenu(r.right - 210, r.top - 12 - entries.length * 40, entries);
  }

  private async put(text: string): Promise<void> {
    await this.app.bridge.call('setInputText', { text });
    this.composer()?.focus();
  }

  private async rewrite(style: RewriteStyle): Promise<void> {
    const before = this.text();
    if (!before.trim()) {
      toast(t('aiRewriteEmpty'), 'info');
      return;
    }
    this.busy = true;
    const b = this.btn;
    const anim = b?.animate([{ opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }], { duration: 900, iterations: Infinity });
    try {
      const after = await this.app.ai.rewrite(before, style);
      // o usuário pode ter mexido no texto enquanto a IA respondia
      if (this.text() !== before) return;
      await this.put(after);
      this.last = { before, after };
      toast(t('aiRewriteDone'), 'ok');
    } catch (err) {
      toast(`${t('error')}: ${err instanceof Error ? err.message : err}`, 'error');
    } finally {
      anim?.cancel();
      this.busy = false;
    }
  }
}

/** Respostas rápidas: digitar "/" no início do campo de mensagem abre a lista de modelos. */
export class QuickReplies {
  private close: (() => void) | null = null;

  constructor(private app: App) {}

  start(): void {
    document.addEventListener('keyup', (e) => this.onKey(e), true);
  }

  private composer(target: EventTarget | null): HTMLElement | null {
    const el = target as HTMLElement | null;
    if (!el?.closest) return null;
    return el.closest('#main footer [contenteditable="true"]');
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.app.store.settings.quickReplies) return;
    const box = this.composer(e.target);
    if (!box) return;
    const text = (box.innerText || '').replace(/\n$/, '');
    if (!text.startsWith('/') || text.includes('\n')) {
      this.close?.();
      this.close = null;
      return;
    }
    if (e.key === 'Escape') {
      this.close?.();
      this.close = null;
      return;
    }
    const q = text.slice(1).toLowerCase();
    const list = this.app.store.data.templates.filter((x) => x.quick && (!q || x.name.toLowerCase().includes(q))).slice(0, 12);
    this.close?.();
    const r = box.getBoundingClientRect();
    this.close = popupMenu(r.left, r.top - Math.min(320, 40 + list.length * 46), list.map((tpl) => ({
      label: tpl.name,
      sub: templateSummary(tpl),
      onClick: () => void this.use(tpl.id),
    })), t('noTemplates'));
  }

  async use(templateId: string): Promise<void> {
    this.close = null;
    const tpl = this.app.template(templateId);
    const chatId = this.app.activeChatId;
    if (!tpl || !chatId) return;
    const vars = await this.app.varsFor(chatId);
    try {
      if (tpl.kind === 'text') await this.app.bridge.call('setInputText', { text: resolveTemplate(tpl, vars).text });
      else {
        await this.app.bridge.call('setInputText', { text: '' });
        await this.app.sendTemplate(chatId, tpl, vars);
      }
    } catch (err) {
      toast(`${t('error')}: ${err instanceof Error ? err.message : err}`, 'error');
    }
  }
}
