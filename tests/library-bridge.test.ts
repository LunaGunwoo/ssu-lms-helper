import { beforeEach, expect, it, vi } from 'vitest';
import { reservationsUrl, type LibraryAction, type LibrarySnapshot, type LibraryTarget, type LibraryView, type Seat } from '../src/library/seat-renewal';

const mock = vi.hoisted(() => ({
  onMessage: vi.fn(), onAlarm: vi.fn(), onRemoved: vi.fn(), contexts: vi.fn(),
  get: vi.fn(), set: vi.fn(), create: vi.fn(), window: vi.fn(),
  alarmGet: vi.fn(), alarmCreate: vi.fn(), alarmClear: vi.fn(),
  send: vi.fn(), reload: vi.fn(), activate: vi.fn(), focus: vi.fn(), confirm: vi.fn(),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      id: 'extension', getURL: (path: string) => 'chrome-extension://extension/' + path.replace(/^\//, ''),
      getContexts: mock.contexts, onMessage: { addListener: mock.onMessage },
    },
    storage: { session: { get: mock.get, set: mock.set } },
    tabs: {
      onRemoved: { addListener: mock.onRemoved }, create: mock.create,
      sendMessage: mock.send, reload: mock.reload, update: mock.activate,
    },
    windows: { get: mock.window, getLastFocused: mock.window, update: mock.focus },
    alarms: {
      onAlarm: { addListener: mock.onAlarm }, get: mock.alarmGet,
      create: mock.alarmCreate, clear: mock.alarmClear,
    },
  },
}));

import { installLibraryBridge } from '../src/library/bridge';

const seat = { key: '예약-A', name: '열람실 42', used: 0, limit: 2, renewable: false, canWait: true };
let page: LibrarySnapshot | undefined;
let saved: object;
let now: number;

function request(action: LibraryAction, desired?: LibraryTarget, url = 'chrome-extension://extension/popup.html') {
  const receive = mock.onMessage.mock.lastCall![0];
  return new Promise<LibraryView>(resolve => receive({
    type: 'LIBRARY_CARD', action, key: desired?.key, used: desired?.used,
  }, { id: 'extension', url }, resolve));
}

function show(changes: Partial<Seat> = {}, account = 'patron-one') {
  page = { documentId: 'library-document', account, status: 'seat', seat: { ...seat, ...changes } };
}

async function alarm() {
  now += 60_000;
  mock.onAlarm.mock.lastCall![0]({ name: 'library-renewal' });
  return request('status');
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  saved = {};
  mock.get.mockImplementation(async () => structuredClone(saved));
  mock.set.mockImplementation(async value => { saved = structuredClone(value); });
  mock.contexts.mockResolvedValue([{ documentId: 'popup-document', windowId: 9, incognito: false }]);
  mock.window.mockResolvedValue({ id: 9, incognito: false });
  mock.create.mockResolvedValue({ id: 100 });
  mock.activate.mockResolvedValue({ id: 100, windowId: 9 });
  mock.send.mockImplementation(async (_tab, message) =>
    message.type === 'LIBRARY_INSPECT' ? page
      : message.type === 'LIBRARY_CONFIRM' ? mock.confirm(message.target) : undefined);
  mock.reload.mockImplementation(async () => {
    if (page) page = { ...page, documentId: page.documentId + '-reloaded' };
  });
  mock.confirm.mockImplementation(async () => {
    show({ used: 1 });
    return 'confirm-clicked';
  });
  show();
  installLibraryBridge();
});

async function connect() {
  await request('connect');
  return request('status');
}

function pageChanged(tabId = 100, url = reservationsUrl) {
  mock.onMessage.mock.lastCall![0]({ type: 'LIBRARY_PAGE' }, {
    id: 'extension', url, frameId: 0, tab: { id: tabId },
  }, () => {});
}

function tabRequest(action: 'status' | 'resume' | 'auto-on' | 'auto-reserve' | 'auto-off', sender = {}, documentId = page?.documentId) {
  const receive = mock.onMessage.mock.lastCall![0];
  return new Promise<LibraryView | null>(resolve => receive({
    type: 'LIBRARY_TAB', action, documentId, key: seat.key, used: seat.used,
  }, { id: 'extension', url: reservationsUrl, frameId: 0, tab: { id: 100 }, ...sender }, resolve));
}

it('refreshes a foreground empty or reserved tab once and lets a manual refresh bypass that interval', async () => {
  const reserved = {
    documentId: 'reserved-document', account: 'patron-one',
    status: 'reserved' as const, reservationName: seat.name, reservationKey: seat.key,
  };
  page = { documentId: 'empty-document', account: 'patron-one', status: 'empty' };
  await connect();
  mock.reload.mockImplementationOnce(async () => { page = reserved; });
  expect(await tabRequest('resume')).toMatchObject({
    status: 'reserved', reservationName: seat.name, autoEnabled: false,
  });
  expect(await request('status')).toMatchObject({ status: 'reserved' });
  expect(await tabRequest('auto-on')).toMatchObject({ autoEnabled: false });
  expect(await tabRequest('resume')).toMatchObject({ status: 'reserved' });
  expect(mock.reload).toHaveBeenCalledTimes(1);
  mock.reload.mockImplementationOnce(async () => { show(); });
  expect(await request('refresh')).toMatchObject({ status: 'seat', seat });
  expect(await tabRequest('resume')).toMatchObject({ status: 'seat' });
  expect(mock.reload).toHaveBeenCalledTimes(2);
  expect(mock.confirm).not.toHaveBeenCalled();
});

function showReserved(key = seat.key) {
  page = {
    status: 'reserved', reservationName: seat.name, reservationKey: key,
    documentId: 'reserved-document', account: 'patron-one',
  };
}

it('keeps a reserved auto renewal through worker restart and entry, then renews once for the same reservation', async () => {
  showReserved();
  await connect();
  expect(await tabRequest('auto-reserve')).toMatchObject({ autoWaiting: true, autoEnabled: false });
  expect(await request('status')).toMatchObject({ autoWaiting: true });
  expect(mock.alarmCreate).toHaveBeenCalledWith('library-renewal', { periodInMinutes: 1 });
  installLibraryBridge();
  expect(await alarm()).toMatchObject({ status: 'reserved', autoWaiting: true });
  expect(mock.confirm).not.toHaveBeenCalled();
  page = { documentId: 'entry-document', account: 'patron-one', status: 'entry' };
  expect(await alarm()).toMatchObject({ status: 'entry', autoWaiting: true, autoEnabled: false });
  expect(mock.confirm).not.toHaveBeenCalled();
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ status: 'seat', autoEnabled: true, result: 'renewed' });
  expect(await tabRequest('status')).not.toHaveProperty('autoWaiting');
  expect(mock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: seat.key, used: 0 }));
  await alarm();
  expect(mock.confirm).toHaveBeenCalledTimes(1);
});

it.each(['different-time', 'other-account', 'cancel', 'close', 'empty', 'away'] as const)(
  'clears the reservation intent on %s before an eligible seat can renew',
  async cause => {
    showReserved();
    await connect();
    expect(await request('auto-reserve', { key: seat.key })).toMatchObject({ autoWaiting: true });
    if (cause === 'cancel') await tabRequest('auto-off');
    if (cause === 'close') mock.onRemoved.mock.lastCall![0](100);
    if (cause === 'empty' || cause === 'away') {
      page = { documentId: 'other-document', account: 'patron-one', status: cause };
      await alarm();
    }
    show(
      { renewable: true, ...(cause === 'different-time' ? { key: 'same-seat-different-time' } : {}) },
      cause === 'other-account' ? 'other-patron' : undefined,
    );
    const result = await alarm();
    expect(result.autoWaiting).toBeUndefined();
    expect(result.autoEnabled ?? false).toBe(false);
    expect(mock.confirm).not.toHaveBeenCalled();
  },
);

it.each(['login', 'entry', 'busy'] as const)('leaves the official %s screen in place on tab resume', async status => {
  page = { documentId: 'library-document', account: 'patron-one', status: 'empty' };
  await connect();
  page = status === 'login'
    ? { documentId: 'library-document', status: 'login', loginPage: false }
    : { documentId: 'library-document', status, account: 'patron-one' };
  await tabRequest('resume');
  expect(mock.reload).not.toHaveBeenCalled();
});

it('restricts tab controls to the linked top-level OASIS document and leaves status reads side-effect free', async () => {
  expect(await tabRequest('status')).toBeNull();
  await connect();
  expect(await tabRequest('status', { tab: { id: 101 } })).toBeNull();
  expect(await tabRequest('status', { tab: { id: 100, incognito: true } })).toBeNull();
  expect(await tabRequest('auto-on', { frameId: 1 })).toBeNull();
  expect(await tabRequest('auto-on', { url: 'https://oasis.ssu.ac.kr/login' })).toBeNull();
  expect(await tabRequest('auto-on', {}, 'old-document')).toBeNull();
  expect(await tabRequest('status')).toMatchObject({ status: 'seat', autoEnabled: false });
  expect(mock.reload).not.toHaveBeenCalled();
  show({}, 'patron-two');
  expect(await tabRequest('auto-on')).toMatchObject({ autoEnabled: false });
  expect(mock.reload).not.toHaveBeenCalled();
});

it('shares auto renewal state and preserves pending verification when the tab stops it', async () => {
  const initial = { ...seat, renewable: true };
  show(initial);
  await connect();
  mock.confirm.mockResolvedValueOnce('confirm-clicked');
  expect(await tabRequest('auto-on')).toMatchObject({ autoEnabled: true, pending: 'checking' });
  expect(await request('status')).toMatchObject({ autoEnabled: true, pending: 'checking' });
  expect(await tabRequest('auto-off')).toMatchObject({ autoEnabled: false, pending: 'checking' });
  expect(mock.send).toHaveBeenCalledWith(100, { type: 'LIBRARY_TAB_CHANGED' }, { frameId: 0 });
  show({ used: 1 });
  expect(await request('status')).toMatchObject({ autoEnabled: false, result: 'renewed' });
  expect(mock.confirm).toHaveBeenCalledOnce();
  await request('auto-on', { ...seat, used: 1 });
  expect(await tabRequest('status')).toMatchObject({ autoEnabled: true });
});

it('restores Auto Renew across worker restart and renews once per eligible round', async () => {
  expect(await connect()).toMatchObject({ seat });
  expect(await request('auto-on', seat)).toMatchObject({ autoEnabled: true });
  expect(mock.alarmCreate).toHaveBeenCalledWith('library-renewal', { periodInMinutes: 1 });
  installLibraryBridge();
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ result: 'renewed', autoEnabled: true, seat: { used: 1 } });
  expect(mock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    account: 'patron-one', documentId: 'library-document-reloaded', key: seat.key, used: 0,
  }));
  await alarm();
  expect(mock.confirm).toHaveBeenCalledTimes(1);
  show({ used: 1, renewable: true });
  mock.confirm.mockImplementationOnce(async () => {
    show({ used: 2, canWait: false });
    return 'confirm-clicked';
  });
  expect(await alarm()).toMatchObject({ result: 'renewed', autoEnabled: false, seat: { used: 2 } });
  await alarm();
  expect(mock.confirm).toHaveBeenCalledTimes(2);
  expect(mock.create).toHaveBeenCalledTimes(1);
});

it('preserves an uncertain attempt across worker restart and rechecks it without submitting again', async () => {
  const renewable = { ...seat, renewable: true };
  show(renewable);
  await connect();
  mock.confirm.mockImplementationOnce(async () => {
    page = undefined;
    return undefined;
  });
  expect(await request('renew', renewable)).toMatchObject({ pending: 'checking', blocked: true });
  installLibraryBridge();
  show(renewable);
  expect(await alarm()).toMatchObject({ pending: 'checking', blocked: true });
  await request('renew', renewable);
  expect(mock.confirm).toHaveBeenCalledTimes(1);
});

it('stops on a changed OASIS identity or expired session and reuses the existing tab for login', async () => {
  await connect();
  await request('auto-on', seat);
  show({ renewable: true }, 'patron-two');
  expect(await alarm()).toMatchObject({ status: 'disconnected', result: 'changed' });
  show({}, 'patron-two');
  expect(await request('connect')).toMatchObject({ seat, status: 'seat' });
  expect(mock.create).toHaveBeenCalledOnce();
  await request('auto-on', seat);
  page = { documentId: 'logged-out', status: 'login', loginPage: true };
  expect(await alarm()).toMatchObject({ status: 'login', result: 'changed' });
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.create).toHaveBeenCalledOnce();
  await request('connect');
  expect(mock.activate).toHaveBeenCalledWith(100, { active: true });
  expect(mock.create).toHaveBeenCalledOnce();
});

it('rejects Canvas and non-popup senders, and reuses the explicitly connected tab', async () => {
  expect(await request('connect', undefined, 'https://canvas.ssu.ac.kr/')).toEqual({ status: 'error' });
  mock.contexts.mockResolvedValueOnce([]);
  expect(await request('connect')).toEqual({ status: 'error' });
  expect(mock.create).not.toHaveBeenCalled();
  expect(await request('connect')).toMatchObject({ status: 'loading' });
  expect(mock.create).toHaveBeenCalledExactlyOnceWith({
    url: 'https://oasis.ssu.ac.kr/mylibrary/seat/reservations', windowId: 9, active: true,
  });
  await request('connect');
  expect(mock.activate).toHaveBeenCalledWith(100, { active: true });
  expect(mock.create).toHaveBeenCalledOnce();
});

it('reports an entry prompt and leaves the official tab closed until the user asks', async () => {
  const renewable = { ...seat, renewable: true };
  show(renewable);
  await connect();
  mock.confirm.mockImplementationOnce(async () => {
    page = { documentId: 'library-document', account: 'patron-one', status: 'entry' };
    return 'confirm-clicked';
  });
  const result = await request('renew', renewable);
  expect(result).toMatchObject({ status: 'entry', result: 'entry' });
  expect(result).not.toHaveProperty('pending');
  expect(mock.confirm).toHaveBeenCalledTimes(1);
  expect(mock.create).toHaveBeenCalledOnce();
});

it('keeps private popups separate and opens the connected tab in the private window', async () => {
  mock.contexts.mockResolvedValue([{ documentId: 'private-popup', windowId: 4, incognito: true }]);
  mock.window.mockResolvedValue({ id: 4, incognito: true });
  expect(await request('status')).toEqual({ status: 'disconnected' });
  expect(await request('connect')).toMatchObject({ status: 'loading' });
  expect(mock.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ windowId: 4 }));
});

it('turns off Auto Renew before a later alarm can renew', async () => {
  await connect();
  await request('auto-on', seat);
  expect(await request('auto-off')).toMatchObject({ autoEnabled: false });
  show({ renewable: true });
  await alarm();
  expect(mock.confirm).not.toHaveBeenCalled();
});

it('refreshes the linked tab and waits for its next document before reading the new seat', async () => {
  await connect();
  const stale = page;
  mock.reload.mockImplementationOnce(async () => {
    mock.send.mockResolvedValueOnce(stale);
    page = { documentId: 'fresh-document', account: 'patron-one', status: 'empty' };
  });
  expect(await request('refresh')).toMatchObject({ status: 'empty' });
  expect(mock.reload).toHaveBeenCalledExactlyOnceWith(100);
});

it('accepts the sign-in update from the linked tab without a second connection', async () => {
  page = { documentId: 'login', status: 'login', loginPage: true };
  expect(await connect()).toMatchObject({ status: 'login' });
  show();
  pageChanged(101);
  expect(await request('status')).toMatchObject({ status: 'login' });
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'seat', seat });
  expect(mock.create).toHaveBeenCalledOnce();
});

it('returns the linked tab from the library home after login and reads the new document', async () => {
  page = { documentId: 'login', status: 'login', loginPage: true };
  expect(await connect()).toMatchObject({ status: 'login' });
  page = { documentId: 'home', account: 'patron-one', status: 'away' };
  mock.activate.mockImplementationOnce(async () => {
    mock.send.mockResolvedValueOnce(page);
    show();
    return { id: 100, windowId: 9 };
  });
  pageChanged(100, 'https://oasis.ssu.ac.kr/');
  expect(await request('status')).toMatchObject({ status: 'seat', seat, autoEnabled: false });
  expect(mock.activate).toHaveBeenCalledExactlyOnceWith(100, { url: reservationsUrl });
  expect(mock.create).toHaveBeenCalledOnce();
});

it('offers reconnect if the site sends the tab back to login and home again', async () => {
  page = { documentId: 'login', status: 'login', loginPage: true };
  await connect();
  page = { documentId: 'home', account: 'patron-one', status: 'away' };
  mock.activate.mockImplementationOnce(async () => {
    page = { documentId: 'redirected-login', status: 'login', loginPage: true };
    return { id: 100, windowId: 9 };
  });
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'login' });
  page = { documentId: 'redirected-home', account: 'patron-one', status: 'away' };
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'away' });
  expect(mock.activate).toHaveBeenCalledOnce();
});

it('stops auto renewal after leaving reservations and reconnects on the same tab', async () => {
  await connect();
  await request('auto-on', seat);
  page = { documentId: 'home', account: 'patron-one', status: 'away' };
  pageChanged(100, 'https://oasis.ssu.ac.kr/');
  expect(await request('status')).toMatchObject({ status: 'away', autoEnabled: false });
  expect(mock.activate).not.toHaveBeenCalled();
  mock.activate.mockImplementationOnce(async () => {
    show({ renewable: true });
    return { id: 100, windowId: 9 };
  });
  expect(await request('connect')).toMatchObject({ status: 'loading', autoEnabled: false });
  expect(mock.activate).toHaveBeenCalledExactlyOnceWith(100, { active: true, url: reservationsUrl });
  expect(await request('status')).toMatchObject({ status: 'seat', autoEnabled: false });
  await alarm();
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.create).toHaveBeenCalledOnce();
});

it('offers a same-tab retry after the reservations page exceeds the load deadline', async () => {
  page = { documentId: 'stalled', account: 'patron-one', status: 'loading' };
  await request('connect');
  mock.send.mockImplementationOnce(async () => {
    now += 7000;
    return page;
  });
  expect(await request('status')).toMatchObject({ status: 'load-error', autoEnabled: false });
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'load-error' });
  mock.activate.mockImplementationOnce(async () => {
    show();
    return { id: 100, windowId: 9 };
  });
  expect(await request('connect')).toMatchObject({ status: 'loading' });
  expect(await request('status')).toMatchObject({ status: 'seat', seat });
  expect(mock.activate).toHaveBeenCalledExactlyOnceWith(100, { active: true, url: reservationsUrl });
});

it.each(['login', 'entry'] as const)('keeps the official %s screen in place on refresh', async status => {
  await connect();
  page = status === 'login'
    ? { documentId: 'login', status, loginPage: true }
    : { documentId: 'entry', status, account: 'patron-one' };
  expect(await request('refresh')).toMatchObject({ status });
  expect(mock.reload).not.toHaveBeenCalled();
});

it('disconnects and turns off Auto Renew when the connected tab closes', async () => {
  await connect();
  await request('auto-on', seat);
  mock.onRemoved.mock.lastCall![0](100);
  show({ renewable: true });
  expect(await alarm()).toEqual({ status: 'disconnected' });
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.alarmClear).toHaveBeenCalledWith('library-renewal');
});

it('shows success before the count updates and rebinds Auto Renew after the reservation time changes', async () => {
  const initial = { ...seat, renewable: true };
  show(initial);
  await connect();
  mock.confirm.mockImplementationOnce(async target => {
    page = { ...page!, renewedAttempt: target.attemptId };
    return 'confirm-clicked';
  });
  const issued = await request('auto-on', initial);
  expect(issued).toMatchObject({ autoEnabled: true, blocked: true, result: 'renewed', seat: { used: 0 } });
  expect(issued).not.toHaveProperty('pending');
  show({ key: '예약-갱신됨', used: 1, renewable: true });
  expect(await request('status')).toMatchObject({ autoEnabled: true, seat: { key: '예약-갱신됨', used: 1 } });
  expect(mock.confirm).toHaveBeenCalledTimes(1);
  mock.confirm.mockImplementationOnce(async () => {
    show({ key: '예약-갱신됨', used: 2, canWait: false });
    return 'confirm-clicked';
  });
  expect(await alarm()).toMatchObject({ autoEnabled: false, result: 'renewed', seat: { used: 2 } });
  expect(mock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ key: '예약-갱신됨', used: 1 }));
});

it('lets the user turn off Auto Renew during confirmation and still reports that renewal', async () => {
  const initial = { ...seat, renewable: true };
  show(initial);
  await connect();
  mock.confirm.mockResolvedValueOnce('confirm-clicked');
  expect(await request('auto-on', initial)).toMatchObject({ autoEnabled: true, pending: 'checking' });
  expect(await request('auto-off')).toMatchObject({ autoEnabled: false, pending: 'checking' });
  show({ used: 1, renewable: true });
  expect(await alarm()).toMatchObject({ autoEnabled: false, result: 'renewed' });
  await alarm();
  expect(mock.confirm).toHaveBeenCalledTimes(1);
});

it('keeps unrecognized notices from validating a changed reservation and stops after the verification deadline', async () => {
  const initial = { ...seat, renewable: true };
  show(initial);
  await connect();
  mock.confirm.mockImplementationOnce(async () => {
    show({ key: '다른 예약시각', used: 1 });
    page = { ...page!, renewedAttempt: 'previous-attempt' };
    return 'confirm-clicked';
  });
  expect(await request('auto-on', initial)).toMatchObject({ pending: 'checking' });
  now += 120_000;
  expect(await request('status')).toMatchObject({ autoEnabled: false, result: 'unknown' });
  expect(mock.confirm).toHaveBeenCalledTimes(1);
});

it('stops when the linked tab shows a different seat before the next automatic renewal', async () => {
  await connect();
  await request('auto-on', seat);
  show({ key: '다른 좌석', name: '열람실 99', renewable: true });
  expect(await alarm()).toMatchObject({ autoEnabled: false, result: 'changed' });
  expect(mock.confirm).not.toHaveBeenCalled();
});

it('freshens the visible card at the minute boundary while automatic renewal is off', async () => {
  await connect();
  await request('status');
  expect(mock.reload).not.toHaveBeenCalled();
  now += 60_000;
  mock.reload.mockImplementationOnce(async () => {
    show({ endsAt: now + 251 * 60_000 });
    page = { ...page!, documentId: 'fresh-document' };
  });
  expect(await request('status')).toMatchObject({ seat: { endsAt: now + 251 * 60_000 } });
  await request('status');
  expect(mock.reload).toHaveBeenCalledTimes(1);
  expect(mock.confirm).not.toHaveBeenCalled();
});
