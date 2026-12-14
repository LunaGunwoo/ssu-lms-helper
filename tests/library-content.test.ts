// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import library from '../entrypoints/library.content';
import { reservationsPath, type LibrarySnapshot } from '../src/library/seat-renewal';

const runtime = vi.hoisted(() => ({
  id: 'extension',
  getURL: (path: string) => `chrome-extension://extension${path}`,
  sendMessage: vi.fn(async () => null),
  onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
}));
vi.mock('wxt/browser', () => ({ browser: { runtime } }));

it('attributes the official entry dialog to the confirmation that opened it', async () => {
  const originalPath = location.pathname;
  const controller = new AbortController();
  const account = 'synthetic-patron';
  history.replaceState(null, '', reservationsPath);
  document.cookie = `LOPE_PYXIS3_SSU=${encodeURIComponent(JSON.stringify({
    id: account, expireDate: '2099-01-01T00:00:00Z',
  }))}; path=/`;
  document.body.innerHTML = `
    <ik-seat-reservations><mat-accordion><mat-expansion-panel>
      <mat-panel-title><span class="ikc-titleStatement">테스트 좌석</span></mat-panel-title>
      <mat-panel-description><ul><li><span>예약 A</span></li></ul></mat-panel-description>
      <div class="ikc-panel-content"><ul><li><label>연장</label><span>0 / 2</span></li></ul></div>
      <mat-action-row><button color="primary">연장</button><button color="accent">반납</button></mat-action-row>
    </mat-expansion-panel></mat-accordion></ik-seat-reservations>`;

  const entry = document.createElement('mat-dialog-container');
  entry.id = 'checkinGuideDialog';
  const officialConfirmation = vi.fn(() => document.body.append(entry));
  document.querySelector('button[color="primary"]')!.addEventListener('click', () => {
    const dialog = document.createElement('mat-dialog-container');
    dialog.id = 'confirmDialog';
    dialog.innerHTML = `
      <h2 md-dialog-title>연장 확인</h2><p mat-dialog-content>연장하시겠습니까?</p>
      <div md-dialog-actions><button color="primary">확인</button></div>`;
    dialog.querySelector('button')!.addEventListener('click', () => {
      dialog.remove();
      officialConfirmation();
    });
    document.body.append(dialog);
  });

  try {
    await library.main({
      signal: controller.signal, isInvalid: false, addEventListener: vi.fn(), setInterval: vi.fn(),
    } as unknown as NonNullable<Parameters<typeof library.main>[0]>);
    const receive = runtime.onMessage.addListener.mock.lastCall![0];
    const request = <T>(message: object) => new Promise<T>(resolve => receive(message, { id: runtime.id }, resolve));
    const inspect = () => request<LibrarySnapshot>({ type: 'LIBRARY_INSPECT' });
    const page = await inspect();
    if (page.status !== 'seat') throw new Error('Expected the synthetic reservation');
    const confirm = () => request({
      type: 'LIBRARY_CONFIRM', view: { status: 'seat' },
      target: { attemptId: 'attempt-A', documentId: page.documentId, account, key: page.seat.key, used: 0 },
    });

    document.body.append(entry);
    expect(await inspect()).not.toHaveProperty('entryAttempt');
    expect(await confirm()).toBe('stopped');
    expect(officialConfirmation).not.toHaveBeenCalled();
    entry.remove();

    expect(await confirm()).toBe('confirm-clicked');
    expect(officialConfirmation).toHaveBeenCalledOnce();
    expect(await inspect()).toMatchObject({ status: 'entry', entryAttempt: 'attempt-A' });
    entry.remove();
    expect(await inspect()).toMatchObject({ status: 'seat', entryAttempt: 'attempt-A', seat: { used: 0 } });
  } finally {
    controller.abort();
    document.cookie = 'LOPE_PYXIS3_SSU=; max-age=0; path=/';
    document.body.replaceChildren();
    history.replaceState(null, '', originalPath);
  }
});
