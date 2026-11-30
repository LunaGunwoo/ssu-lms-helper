import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  currentSeat, dialogSelector, libraryAccount, libraryOrigin, renewalConfirmation,
  reservationsPath, verificationTime, watchRenewalNotice, type LibrarySnapshot, type RenewalTarget,
} from '../src/library/seat-renewal';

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
      const found = currentSeat(page);
      if (found) {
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

    async function confirm(target: RenewalTarget) {
      const page = root();
      const found = page && currentSeat(page);
      const matches = () => !ctx.isInvalid && path() === reservationsPath &&
        documentId === target.documentId && account() === target.account;
      if (!page || confirming || !matches() || inspect().status !== 'seat' || !found?.renew ||
          found.seat.key !== target.key || found.seat.used !== target.used) return 'stopped';
      confirming = true;
      try {
        const deadline = Date.now() + 3500;
        found.renew.click();
        while (Date.now() < deadline && matches()) {
          const yes = renewalConfirmation(document.getElementById('confirmDialog'));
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
            yes.click();
            return 'confirm-clicked';
          }
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        return 'stopped';
      } finally {
        confirming = false;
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
        if (message.type === 'LIBRARY_CONFIRM') {
          void confirm(message.target).then(respond, () => respond('unknown'));
          return true;
        }
      };
    browser.runtime.onMessage.addListener(receive);
    ctx.signal.addEventListener('abort', () => browser.runtime.onMessage.removeListener(receive), { once: true });
    let lastState = '';
    function notify() {
      const page = inspected || path() === reservationsPath || path() === '/login' ? inspect() : undefined;
      const seat = page?.status === 'seat' ? page.seat : undefined;
      const state = page ? JSON.stringify([
        page.status, page.account, page.renewedAttempt, seat?.key, seat?.used,
        seat?.renewable, seat?.remaining, seat?.endsAt,
      ]) : 'away';
      if (state === lastState) return;
      lastState = state;
      void browser.runtime.sendMessage({ type: 'LIBRARY_PAGE' }).catch(() => {
        if (lastState === state) lastState = '';
      });
    }
    ctx.setInterval(notify, 1000);
    notify();
  },
});
