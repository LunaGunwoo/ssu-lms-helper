// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { currentSeat, renewalConfirmation } from '../src/library/seat-renewal';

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
  expect(currentSeat(root)).toEqual({ key: seat.key, renew: undefined });

  root.querySelector('.ikc-panel-content span')!.textContent = '1 / 2';
  expect(currentSeat(root)?.key).not.toBe(seat.key);
  root.querySelector('.ikc-panel-content span')!.textContent = '2 / 2';
  expect(currentSeat(root)).toBeUndefined();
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
