// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { currentSeat, libraryAccount, readSeatReservation, remainingMinutes, renewalConfirmation, watchRenewalNotice } from '../src/library/seat-renewal';

function reservations() {
  const root = document.createElement('ik-seat-reservations');
  root.innerHTML = `
    <mat-accordion>
      <mat-expansion-panel>
        <mat-panel-title><span class="ikc-titleStatement">마루열람실 42</span></mat-panel-title>
        <mat-panel-description><ul><li><label>예약일시</label><span>11/28 10:00</span></li></ul></mat-panel-description>
        <div class="ikc-panel-content"><ul><li><label>연장</label><span>0 / 2</span></li></ul></div>
        <mat-action-row>
          <button color="primary">연장</button>
          <button color="accent">반납</button>
        </mat-action-row>
      </mat-expansion-panel>
    </mat-accordion>`;
  return root;
}

it('identifies the active seat before and after the official renew button becomes available', () => {
  const root = reservations();
  const renew = root.querySelector<HTMLButtonElement>('button[color="primary"]')!;
  const seat = currentSeat(root)!;
  expect(seat.renew).toBe(renew);
  renew.disabled = true;
  expect(currentSeat(root)).toMatchObject({
    seat: { key: seat.seat.key, renewable: false, canWait: true },
    renew: undefined,
  });

  root.querySelector('.ikc-panel-content span')!.textContent = '1 / 2';
  expect(currentSeat(root)?.seat).toMatchObject({ key: seat.seat.key, used: 1 });
  root.querySelector('.ikc-panel-content span')!.textContent = '2 / 2';
  expect(currentSeat(root)?.seat).toMatchObject({ key: seat.seat.key, used: 2, canWait: false });
});

it('recognizes an OASIS booking before use starts without treating it as renewable', () => {
  const root = reservations();
  root.querySelector('button[color="primary"]')!.remove();
  root.querySelector('.ikc-panel-content li')!.remove();
  const action = root.querySelector('button[color="accent"]')!;
  action.textContent = '예약취소';
  expect(readSeatReservation(root)).toEqual({
    status: 'reserved', reservationName: '마루열람실 42',
    reservationKey: JSON.stringify(['마루열람실 42', '11/28 10:00']),
  });
  expect(currentSeat(root)).toBeUndefined();
  action.textContent = '반납';
  expect(readSeatReservation(root)).toBeUndefined();
});

it('reads only a live patron identity from the site login profile', () => {
  const expires = '2030-01-01T00:00:00Z';
  const profile = encodeURIComponent(JSON.stringify({ id: 312, expireDate: expires }));
  expect(libraryAccount(`other=1; LOPE_PYXIS3_SSU=${profile}`, Date.parse(expires) - 1)).toBe('312');
  expect(libraryAccount(`LOPE_PYXIS3_SSU=${profile}`, Date.parse(expires))).toBeUndefined();
  expect(libraryAccount('LOPE_PYXIS3_SSU=unrecognized')).toBeUndefined();
});

it('keeps the same reservation key after a successful renewal', () => {
  const root = reservations();
  const original = currentSeat(root)!.seat;
  const count = root.querySelector('.ikc-panel-content span')!;
  count.innerHTML = '2 / 2<span> (연장 불가)</span>';
  expect(currentSeat(root)?.seat).toMatchObject({
    key: original.key, used: 2, limit: 2, renewable: false, canWait: false,
  });
});

it('treats the OASIS bare remaining value as minutes and counts down from the read time', () => {
  const root = reservations();
  root.querySelector('.ikc-panel-content ul')!.insertAdjacentHTML(
    'beforeend', '<li><label>잔여시간</label><span><span>261</span> / 360</span></li>',
  );
  const readAt = 1_000_000;
  const end = currentSeat(root, readAt)!.seat.endsAt!;
  expect(remainingMinutes(end, readAt)).toBe(261);
  expect(remainingMinutes(end, readAt + 10 * 60_000)).toBe(251);
  expect(remainingMinutes(end, end + 1000)).toBe(0);
});

it('ignores an old success notice and accepts a new matching official notice once', async () => {
  const add = (message: string) => {
    const notice = document.createElement('mat-snack-bar-container');
    notice.className = 'toast-message';
    notice.textContent = message;
    document.body.append(notice);
  };
  add('연장되었습니다.');
  const success = vi.fn();
  const stop = watchRenewalNotice(document, success);
  try {
    add('반납되었습니다.');
    await Promise.resolve();
    expect(success).not.toHaveBeenCalled();
    add('연장되었습니다.');
    await Promise.resolve();
    add('연장되었습니다.');
    await Promise.resolve();
    expect(success).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    document.body.replaceChildren();
  }
});

it('reports a newly opened official entry prompt once and still watches for success', async () => {
  const dialog = document.createElement('mat-dialog-container');
  const entry = vi.fn();
  const success = vi.fn();
  const stop = watchRenewalNotice(document, success, entry);
  try {
    dialog.id = 'unrelated-dialog';
    document.body.append(dialog);
    await Promise.resolve();
    expect(entry).not.toHaveBeenCalled();
    dialog.remove();
    dialog.id = 'checkinGuideDialog';
    document.body.append(dialog);
    await Promise.resolve();
    expect(entry).toHaveBeenCalledOnce();
    dialog.append(document.createElement('div'));
    await Promise.resolve();
    expect(entry).toHaveBeenCalledOnce();
    const notice = document.createElement('mat-snack-bar-container');
    notice.className = 'toast-message';
    notice.textContent = '연장되었습니다.';
    document.body.append(notice);
    await Promise.resolve();
    expect(success).toHaveBeenCalledOnce();
  } finally {
    stop();
    document.body.replaceChildren();
  }
});

it('requires one active seat and a matching official renewal confirmation', () => {
  const root = reservations();
  root.querySelector('button[color="accent"]')!.textContent = '예약취소';
  expect(currentSeat(root)).toBeUndefined();

  const dialog = document.createElement('div');
  dialog.innerHTML = `
    <h2 md-dialog-title>연장 확인</h2>
    <div mat-dialog-content><p>연장하시겠습니까?</p></div>
    <div md-dialog-actions><button>취소</button><button color="primary">확인</button></div>`;
  expect(renewalConfirmation(dialog)).toBe(dialog.querySelector('button[color="primary"]'));
  dialog.querySelector('[mat-dialog-content]')!.textContent = '반납하시겠습니까?';
  expect(renewalConfirmation(dialog)).toBeUndefined();
});
