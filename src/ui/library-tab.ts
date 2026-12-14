import tabCss from './library-tab.css?raw';
import { browser } from 'wxt/browser';
import { libraryLoginUrl } from '../library/seat-renewal';

const title = '좌석 자동연장 · ssu-lms-helper';

export function createLibraryTab(iconUrl: string, refresh: () => void) {
  const host = document.createElement('ssu-library-tab');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>${tabCss}</style>
    <div class="veil" aria-hidden="true" hidden></div>
    <header class="notice">
      <img class="icon" width="28" height="28" alt="">
      <div>
        <p class="brand">ssu-lms-helper</p>
        <h1>좌석 자동연장 전용 탭</h1>
      </div>
      <div class="controls">
        <span class="status" role="status"></span>
      </div>
      <div class="copy">
        <p class="guidance"></p>
        <p class="detail"></p>
        <a hidden>도서관 로그인</a>
      </div>
    </header>`;
  shadow.querySelector('img')!.src = iconUrl;
  const veil = shadow.querySelector<HTMLElement>('.veil')!;
  const status = shadow.querySelector('.status')!;
  const guidance = shadow.querySelector('.guidance')!;
  const detail = shadow.querySelector('.detail')!;
  const login = shadow.querySelector('a')!;
  login.href = libraryLoginUrl;

  const inert = new Set<Element>();
  const icons = new Map<HTMLLinkElement, string>();
  const favicon = document.createElement('link');
  const idleIconUrl = browser.runtime.getURL('/icon/library-off.png');
  favicon.rel = 'icon';
  favicon.type = 'image/png';
  favicon.setAttribute('sizes', '32x32');
  let siteTitle = document.title;
  let appliedTitle: string | undefined;

  function identify() {
    const active = host.hasAttribute('data-active');
    const nextTitle = title;
    if (document.title !== appliedTitle) siteTitle = document.title;
    appliedTitle = nextTitle;
    if (document.title !== nextTitle) document.title = nextTitle;
    const href = active ? iconUrl : idleIconUrl;
    if (favicon.href !== href) favicon.href = href;
    for (const link of document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')) {
      if (link === favicon) continue;
      icons.set(link, link.rel);
      link.rel = '';
    }
    if (!favicon.isConnected) document.head.append(favicon);
  }

  const headObserver = new MutationObserver(identify);
  const bodyObserver = new MutationObserver(refresh);

  function unlock() {
    for (const node of inert) node.removeAttribute('inert');
    inert.clear();
  }

  function write(element: Element, text: string) {
    if (element.textContent !== text) element.textContent = text;
  }

  return {
    render(state: {
      locked: boolean; active: boolean; loginLink: boolean;
      status: string; guidance: string; detail: string;
    }) {
      const modeChanged = host.hasAttribute('data-active') !== state.active;
      host.toggleAttribute('data-active', state.active);
      if (!host.isConnected) {
        document.body.prepend(host);
        identify();
        headObserver.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['rel'] });
        bodyObserver.observe(document.body, { childList: true, subtree: true });
      } else if (modeChanged) identify();
      if (state.locked) {
        for (const child of document.body.children) {
          if (child === host || child.hasAttribute('inert')) continue;
          child.setAttribute('inert', '');
          inert.add(child);
        }
        for (const child of inert) {
          if (child.parentNode === document.body) continue;
          child.removeAttribute('inert');
          inert.delete(child);
        }
      } else unlock();
      host.toggleAttribute('data-locked', state.locked);
      veil.hidden = !state.locked;
      login.hidden = !state.loginLink;
      write(status, state.status);
      write(guidance, state.guidance);
      write(detail, state.detail);
    },
    remove() {
      if (!host.isConnected && !favicon.isConnected) return;
      bodyObserver.disconnect();
      headObserver.disconnect();
      unlock();
      for (const [link, rel] of icons) {
        if (link.rel === '') link.rel = rel;
      }
      icons.clear();
      favicon.remove();
      if (document.title === appliedTitle) document.title = siteTitle;
      appliedTitle = undefined;
      host.remove();
    },
  };
}
