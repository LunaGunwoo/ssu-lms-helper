import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  currentSeat, dialogSelector, libraryAccount, libraryNotice, libraryOrigin, renewalConfirmation,
  readSeatReservation, reservationsPath, verificationTime, watchRenewalNotice, type LibrarySnapshot, type LibraryView,
  type RenewalTarget,
} from '../src/library/seat-renewal';
import { createLibraryTab } from '../src/ui/library-tab';

export default defineContentScript({
  matches: [libraryOrigin + '/*'],
  runAt: 'document_idle',
  main(ctx) {
    const documentId = crypto.randomUUID();
    const path = () => location.pathname.replace(/\/$/, '');
    const account = () => libraryAccount(document.cookie);
    const root = () => document.querySelector('ik-seat-reservations');
    let inspected = false;
    let confirming = false;
    let ownedDialog: Element | null = null;
    let estimate: { key: string; endsAt: number | undefined } | undefined;
    let renewedAttempt: { id: string; account: string } | undefined;
    let entryAttempt: { id: string; account: string } | undefined;
    let stopNotice: (() => void) | undefined;
    ctx.signal.addEventListener('abort', () => stopNotice?.(), { once: true });

    function readPage(owner: string | undefined): LibrarySnapshot {
      if (path() === '/login' || !owner)
        return { documentId, status: 'login', loginPage: path() === '/login' };
      if (path() !== reservationsPath) return { documentId, account: owner, status: 'away' };
      const page = root();
      if (!page) return { documentId, account: owner, status: 'loading' };
      if (document.getElementById('checkinGuideDialog'))
        return { documentId, account: owner, status: 'entry' };
      if (document.querySelector(dialogSelector))
        return { documentId, account: owner, status: 'busy' };
      if (page.querySelector('mat-progress-bar'))
        return { documentId, account: owner, status: 'loading' };
      const found = readSeatReservation(page);
      if (found?.status === 'reserved') return { documentId, account: owner, ...found };
      if (found?.status === 'seat') {
        const seat = found.seat;
        const key = JSON.stringify([owner, seat.key, seat.used, seat.remaining]);
        if (estimate?.key !== key) estimate = { key, endsAt: seat.endsAt };
        if (estimate.endsAt === undefined) delete seat.endsAt;
        else seat.endsAt = estimate.endsAt;
        return { documentId, account: owner, status: 'seat', seat };
      }
      if (page.querySelector('mat-expansion-panel'))
        return { documentId, account: owner, status: 'unsupported' };
      return {
        documentId, account: owner,
        status: page.textContent?.replace(/\s/g, '').includes('예약정보가없습니다.') ? 'empty' : 'loading',
      };
    }

    function inspect(): LibrarySnapshot {
      const owner = account();
      const page = readPage(owner);
      if (path() !== reservationsPath) return page;
      if (renewedAttempt && renewedAttempt.account === owner) page.renewedAttempt = renewedAttempt.id;
      if (entryAttempt && entryAttempt.account === owner) page.entryAttempt = entryAttempt.id;
      return page;
    }

    async function confirm(target: RenewalTarget, committedView: LibraryView) {
      const page = root();
      const found = page && currentSeat(page);
      const matches = () => !ctx.isInvalid && path() === reservationsPath &&
        documentId === target.documentId && account() === target.account;
      if (!page || confirming || !matches() || inspect().status !== 'seat' || !found?.renew ||
          found.seat.key !== target.key || found.seat.used !== target.used) return 'stopped';
      confirming = true;
      try {
        // The new document can receive confirmation before its queued status read returns.
        view = committedView;
        renderTab();
        const deadline = Date.now() + 3500;
        found.renew.click();
        while (Date.now() < deadline && matches()) {
          const dialog = document.getElementById('confirmDialog');
          const yes = renewalConfirmation(dialog);
          if (yes) {
            const latest = currentSeat(page);
            if (document.getElementById('checkinGuideDialog') || latest?.seat.key !== target.key ||
                latest.seat.used !== target.used) return 'stopped';
            stopNotice?.();
            renewedAttempt = undefined;
            entryAttempt = undefined;
            const stop = watchRenewalNotice(document, () => {
              if (!matches()) return;
              renewedAttempt = { id: target.attemptId, account: target.account };
              notify();
            }, () => {
              const current = currentSeat(page)?.seat;
              if (!matches() || current?.key !== target.key || current.used !== target.used) return false;
              entryAttempt = { id: target.attemptId, account: target.account };
              notify();
            });
            const timer = setTimeout(stop, verificationTime);
            stopNotice = () => { stop(); clearTimeout(timer); };
            ownedDialog = dialog;
            renderTab();
            yes.click();
            return 'confirm-clicked';
          }
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        return 'stopped';
      } finally {
        confirming = false;
        renderTab();
      }
    }

    let tab: ReturnType<typeof createLibraryTab> | undefined;
    let view: LibraryView | null = null;
    let reading = false;
    let readAgain: 'status' | 'resume' | undefined;
    let revision = 0;
    const supported = () => path() === reservationsPath || path() === '/login';

    function renderTab() {
      if (!view || !supported() || ctx.isInvalid) {
        tab?.remove();
        return;
      }
      const page = inspect();
      const userAction = page.status === 'login' || page.status === 'entry' ||
        (page.status === 'busy' && !confirming && !ownedDialog?.isConnected);
      const connected = view.status !== 'away' && view.status !== 'disconnected';
      const locked = connected && path() === reservationsPath && !userAction;
      const active = connected && page.status === 'seat' && !view.blocked && !view.entryRetryNeedsRefresh;
      const status = page.status === 'login' ? '로그인 필요'
        : page.status === 'entry' ? '출입 확인 필요'
        : userAction ? '도서관 화면 확인 필요'
        : !connected ? '자동연장 종료'
        : confirming || view.pending ? '연장 확인 중'
        : view.entryRetryNeedsRefresh ? '좌석 새로고침 필요'
        : '좌석 자동연장';
      const liveView = connected && (userAction || (view.status !== 'load-error' && page.status !== 'busy'))
        ? { ...view, ...page }
        : view;
      const guidance = confirming && !userAction ? '연장 결과를 확인하고 있어요.' : libraryNotice(liveView);
      const detail = connected ? '이 탭을 닫으면 자동연장이 종료돼요.' : '';
      tab ??= createLibraryTab(browser.runtime.getURL('/icon/32.png'), renderTab);
      tab.render({
        locked, active,
        loginLink: page.status === 'login' && !page.loginPage, status, guidance, detail,
      });
    }

    async function refreshTab(action: 'status' | 'resume' = 'status') {
      if (ctx.isInvalid || !supported()) return;
      if (path() !== reservationsPath) action = 'status';
      if (reading) {
        if (!readAgain || action === 'resume') readAgain = action;
        return;
      }
      reading = true;
      const request = revision;
      try {
        const next = await browser.runtime.sendMessage({ type: 'LIBRARY_TAB', action, documentId }) as LibraryView | null;
        if (request === revision && supported() && !ctx.isInvalid) {
          view = next;
          renderTab();
        }
      } catch {
        // Keep the last confirmed view until the next notification or focus.
      } finally {
        reading = false;
        if (readAgain) {
          const pending = readAgain;
          readAgain = undefined;
          void refreshTab(pending);
        }
      }
    }

    const receive: Parameters<typeof browser.runtime.onMessage.addListener>[0] =
      (message, sender, respond) => {
        if (sender.id !== browser.runtime.id || ctx.isInvalid || !message || typeof message !== 'object')
          return;
        if (message.type === 'LIBRARY_INSPECT') {
          inspected = true;
          respond(inspect());
        }
        if (message.type === 'LIBRARY_TAB_CHANGED' && supported()) {
          void refreshTab();
          respond(true);
        }
        if (message.type === 'LIBRARY_CONFIRM') {
          void confirm(message.target, message.view).then(respond, () => respond('unknown'));
          return true;
        }
      };
    browser.runtime.onMessage.addListener(receive);
    ctx.signal.addEventListener('abort', () => {
      browser.runtime.onMessage.removeListener(receive);
      tab?.remove();
    }, { once: true });
    let lastState = '';
    function notify() {
      if (!supported() && view) {
        view = null;
        ++revision;
      }
      renderTab();
      const page = inspected || path() === reservationsPath || path() === '/login' ? inspect() : undefined;
      const seat = page?.status === 'seat' ? page.seat : undefined;
      const state = page ? JSON.stringify([
        path(), page.status, page.account, page.renewedAttempt, page.entryAttempt, seat?.key, seat?.used,
        seat?.renewable, seat?.remaining, seat?.endsAt,
        page.status === 'reserved' ? page.reservationKey : undefined,
      ]) : 'away';
      if (state === lastState) return;
      lastState = state;
      void browser.runtime.sendMessage({ type: 'LIBRARY_PAGE' }).then(() => refreshTab(), () => {
        if (lastState === state) lastState = '';
      });
    }
    ctx.addEventListener(window, 'wxt:locationchange', notify);
    ctx.addEventListener(window, 'pageshow', () => void refreshTab());
    ctx.addEventListener(document, 'visibilitychange', () => {
      if (!document.hidden) void refreshTab('resume');
    });
    ctx.setInterval(notify, 1000);
    notify();
  },
});
