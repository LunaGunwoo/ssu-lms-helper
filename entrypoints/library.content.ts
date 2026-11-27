import { defineContentScript } from 'wxt/utils/define-content-script';
import { currentSeat, renewalConfirmation, reservationsPath } from '../src/library/seat-renewal';

const sessionKey = 'ssu-lms-helper.library-renewal';
const lastRequestKey = sessionKey + '.last-request';
const refreshInterval = 60_000;
const maxWait = 4 * 60 * 60_000;
const dialogSelector = 'mat-dialog-container, [role="dialog"], [role="alertdialog"]';

export default defineContentScript({
  matches: ['https://oasis.ssu.ac.kr/*'],
  main(ctx) {
    const controls = document.createElement('section');
    controls.style.cssText = 'margin: 12px 0; display: flex; align-items: center; gap: 12px; flex-wrap: wrap;';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    controls.append(toggle, status);

    const stored = sessionStorage.getItem(sessionKey);
    let pending: { key: string; armedAt: number } | undefined;
    if (stored) {
      try {
        const value = JSON.parse(stored);
        if (typeof value?.key === 'string' && Number.isFinite(value.armedAt)) pending = value;
      } catch {
        sessionStorage.removeItem(sessionKey);
      }
    }

    let refreshAt = Date.now() + refreshInterval;
    let checking = false;

    function stop(message: string) {
      pending = undefined;
      sessionStorage.removeItem(sessionKey);
      status.textContent = message;
    }

    function onReservationsPage() {
      return location.pathname.replace(/\/$/, '') === reservationsPath;
    }

    toggle.addEventListener('click', () => {
      if (pending) {
        stop('자동 연장을 취소했습니다.');
      } else {
        const root = controls.parentElement;
        const seat = root && currentSeat(root);
        if (!onReservationsPage() || !seat) return;
        pending = { key: seat.key, armedAt: Date.now() };
        sessionStorage.setItem(sessionKey, JSON.stringify(pending));
        refreshAt = Date.now() + refreshInterval;
      }
      tick();
    });

    async function renew(key: string) {
      await navigator.locks.request(sessionKey, async () => {
        const root = controls.parentElement;
        const seat = root && currentSeat(root);
        if (ctx.isInvalid || !onReservationsPage() || pending?.key !== key || !seat?.renew ||
            seat.key !== key || document.querySelector(dialogSelector)) return;

        const lastRequest = localStorage.getItem(lastRequestKey);
        if (lastRequest !== null && Number(lastRequest) >= pending.armedAt) {
          stop('다른 탭에서 연장 요청을 보냈습니다. 예약현황을 확인하세요.');
          return;
        }
        localStorage.setItem(lastRequestKey, String(Date.now()));

        // Consume the opt-in before dispatch so a reload or uncertain result cannot retry.
        stop('연장 확인 창을 기다리는 중입니다.');
        seat.renew.click();
        for (let attempt = 0; attempt < 20 && onReservationsPage() && !ctx.isInvalid; attempt++) {
          const confirm = renewalConfirmation(document.getElementById('confirmDialog'));
          if (confirm) {
            confirm.click();
            status.textContent = '연장 요청을 보냈습니다. 도서관 페이지에서 결과를 확인하세요.';
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        status.textContent = '연장 확인 창을 찾지 못했습니다.';
      });
    }

    function tick() {
      if (ctx.isInvalid) return;
      if (!onReservationsPage()) {
        controls.remove();
        if (pending) stop('');
        return;
      }
      const root = document.querySelector('ik-seat-reservations');
      if (!root) return;
      if (controls.parentElement !== root) root.prepend(controls);

      const seat = currentSeat(root);
      const busy = root.querySelector('mat-progress-bar') || document.querySelector(dialogSelector);
      if (pending && Date.now() - pending.armedAt >= maxWait) stop('자동 연장 대기 시간이 끝났습니다.');
      if (pending && !busy && seat?.key !== pending.key) stop('좌석 상태가 바뀌어 자동 연장을 종료했습니다.');

      toggle.textContent = pending ? '자동 연장 취소' : '이 좌석 1회 자동 연장';
      toggle.disabled = checking || (!pending && !seat);
      if (!pending) {
        if (!status.textContent) status.textContent = '연장 가능한 좌석이 있으면 이 탭에서 설정할 수 있습니다.';
        return;
      }

      status.textContent = '연장 가능 여부를 확인 중입니다. 이 탭을 열어 두세요.';
      if (busy || checking) return;
      if (seat?.renew) {
        checking = true;
        void renew(pending.key).catch(() => stop('자동 연장을 실행하지 못했습니다.')).finally(() => {
          checking = false;
          tick();
        });
      } else if (Date.now() >= refreshAt) {
        location.reload();
      }
    }

    ctx.setInterval(tick, 1_000);
    tick();
  },
});
