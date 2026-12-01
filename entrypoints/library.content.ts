import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  currentSeat, dialogSelector, libraryAccount, libraryAutoControl, libraryOrigin, renewalConfirmation,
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
      const success = renewedAttempt;
      return success && success.account === owner && path() === reservationsPath
        ? { ...page, renewedAttempt: success.id }
        : page;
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
            if (latest?.seat.key !== target.key || latest.seat.used !== target.used) return 'stopped';
            stopNotice?.();
            renewedAttempt = undefined;
            const stop = watchRenewalNotice(document, () => {
              if (!matches()) return;
              renewedAttempt = { id: target.attemptId, account: target.account };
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
    let busy = false;
    let failed = false;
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
      const locked = path() === reservationsPath && !userAction;
      const active = !!view.autoEnabled && page.status !== 'login' && page.status !== 'entry';
      const waiting = !!view.autoWaiting && page.status !== 'login';
      const control = controlFor(page);
      const status = page.status === 'login' ? '로그인 필요'
        : page.status === 'entry' ? '출입 확인 필요'
        : userAction ? '도서관 화면 확인 필요'
        : waiting ? '자동연장 대기 중'
        : page.status === 'reserved' ? '좌석 예약됨'
        : active ? '자동연장 켜짐' : '자동연장 꺼짐';
      const guidance = page.status === 'login' ? '이 탭에서 도서관에 로그인해 주세요.'
        : page.status === 'entry' ? '이 탭에서 도서관 출입을 확인해 주세요.'
        : userAction ? '도서관 화면에서 진행 중인 작업을 확인하세요.'
        : waiting ? '좌석 이용이 확인되면 자동으로 시작돼요.'
        : page.status === 'reserved' ? '자동연장을 미리 예약할 수 있어요.'
        : active ? '다른 탭을 사용해도 연장은 계속돼요.'
        : control ? '이 탭에서 자동연장을 시작할 수 있어요.'
        : page.status === 'empty' ? '이용 중인 좌석이 없습니다.'
        : page.status === 'unsupported' ? '연장할 좌석을 확인할 수 없습니다.'
        : view.status === 'disconnected' || view.status === 'load-error'
          ? '확장 팝업에서 좌석을 다시 연결해 주세요.'
        : view.pending || confirming ? '도서관 연장 상태 확인 중'
        : page.status === 'seat' && !page.seat.canWait ? '이 좌석은 지금 자동연장을 시작할 수 없습니다.'
        : '예약현황을 확인하고 있어요.';
      const detail = failed ? '요청을 처리하지 못했어요. 연결 상태를 확인해 주세요.'
        : active ? '이 탭을 닫거나 다른 페이지로 이동하면 자동연장이 종료돼요.'
        : page.status === 'reserved' ? `${page.reservationName} · 예약됨`
        : waiting ? '이 탭을 닫으면 자동연장 예약이 취소돼요.'
        : locked ? '도서관 화면은 조작할 수 없어요.' : '';
      tab ??= createLibraryTab(browser.runtime.getURL('/icon/32.png'), () => void toggleAuto(), renderTab);
      tab.render({
        locked, active, waiting, buttonLabel: locked ? control?.label : undefined, busy,
        loginLink: page.status === 'login' && !page.loginPage, status, guidance, detail,
      });
    }

    function controlFor(page: LibrarySnapshot) {
      const control = view && libraryAutoControl(view);
      if (control?.action === 'auto-off') return control;
      if (control?.action === 'auto-reserve' && page.status === 'reserved' &&
          page.reservationKey === control.target.key) return control;
      if (control?.action === 'auto-on' && page.status === 'seat' &&
          page.seat.key === control.target.key && page.seat.used === control.target.used) return control;
    }

    async function refreshTab(action: 'status' | 'resume' = 'status') {
      if (ctx.isInvalid || !supported()) return;
      if (path() !== reservationsPath) action = 'status';
      if (reading || busy) {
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
        if (readAgain && !busy) {
          const pending = readAgain;
          readAgain = undefined;
          void refreshTab(pending);
        }
      }
    }

    async function toggleAuto() {
      if (!view || !supported() || busy || ctx.isInvalid) return;
      const control = controlFor(inspect());
      if (!control) return;
      busy = true;
      failed = false;
      ++revision;
      renderTab();
      try {
        const next = await browser.runtime.sendMessage({
          type: 'LIBRARY_TAB', action: control.action, documentId,
          key: control.target?.key, used: control.target?.used,
        }) as LibraryView | null;
        if (next && next.status !== 'error') view = next;
        else failed = true;
      } catch {
        failed = true;
      } finally {
        busy = false;
        renderTab();
        const pending = readAgain;
        readAgain = undefined;
        void refreshTab(pending);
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
        path(), page.status, page.account, page.renewedAttempt, seat?.key, seat?.used,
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
