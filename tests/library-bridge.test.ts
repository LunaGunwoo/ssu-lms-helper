import { beforeEach, expect, it, vi } from 'vitest';
import { libraryNotice, reservationsUrl, type LibraryAction, type LibrarySnapshot, type LibraryView, type Seat } from '../src/library/seat-renewal';

const mock = vi.hoisted(() => ({
  onMessage: vi.fn(), onAlarm: vi.fn(), onRemoved: vi.fn(), onUpdated: vi.fn(), contexts: vi.fn(),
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
      onRemoved: { addListener: mock.onRemoved }, onUpdated: { addListener: mock.onUpdated }, create: mock.create,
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
let windowId: number;

function request(action: LibraryAction, url = 'chrome-extension://extension/popup.html') {
  const receive = mock.onMessage.mock.lastCall![0];
  return new Promise<LibraryView>(resolve => receive({
    type: 'LIBRARY_CARD', action, windowId,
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
  windowId = 9;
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

function tabRequest(action: 'status' | 'resume', sender = {}, documentId = page?.documentId) {
  const receive = mock.onMessage.mock.lastCall![0];
  return new Promise<LibraryView | null>(resolve => receive({
    type: 'LIBRARY_TAB', action, documentId,
  }, { id: 'extension', url: reservationsUrl, frameId: 0, tab: { id: 100 }, ...sender }, resolve));
}

function showReserved(key = seat.key) {
  page = {
    status: 'reserved', reservationName: seat.name, reservationKey: key,
    documentId: 'reserved-document', account: 'patron-one',
  };
}

function showEntry(attemptId?: string, documentId = page!.documentId) {
  page = { documentId, account: 'patron-one', status: 'entry', ...(attemptId ? { entryAttempt: attemptId } : {}) };
}

it('starts an eligible round from a single connection and reuses the tab', async () => {
  show({ renewable: true });
  expect(await connect()).toMatchObject({ status: 'seat', result: 'renewed', seat: { used: 1 } });
  expect(mock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    account: 'patron-one', documentId: 'library-document', key: seat.key, used: 0,
  }));
  await request('connect');
  expect(mock.activate).toHaveBeenCalledWith(100, { active: true });
  expect(mock.create).toHaveBeenCalledOnce();
  expect(mock.confirm).toHaveBeenCalledOnce();
});

it('waits for a reservation and automatically renews subsequent bookings', async () => {
  page = { documentId: 'empty', account: 'patron-one', status: 'empty' };
  expect(await connect()).toMatchObject({ status: 'empty' });
  expect(mock.alarmCreate).toHaveBeenCalledWith('library-renewal', { periodInMinutes: 1 });
  showReserved();
  expect(await alarm()).toMatchObject({ status: 'reserved', reservationName: seat.name });
  showEntry();
  expect(await alarm()).toMatchObject({ status: 'entry' });
  expect(mock.confirm).not.toHaveBeenCalled();
  show({ renewable: true });
  pageChanged();
  expect(await request('status')).toMatchObject({ result: 'renewed', seat: { used: 1 } });
  show({ used: 2, canWait: false });
  await alarm();
  expect(mock.confirm).toHaveBeenCalledOnce();

  const nextSeat = { key: '예약-B', name: '열람실 99' };
  show({ ...nextSeat, renewable: true });
  mock.confirm.mockImplementationOnce(async () => {
    show({ ...nextSeat, used: 1 });
    return 'confirm-clicked';
  });
  expect(await alarm()).toMatchObject({ result: 'renewed', seat: { ...nextSeat, used: 1 } });
  expect(mock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ key: nextSeat.key, used: 0 }));
});

it('restores tracking after worker restart and renews distinct eligible rounds', async () => {
  expect(await connect()).toMatchObject({ seat });
  installLibraryBridge();
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ result: 'renewed', seat: { used: 1 } });
  expect(mock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: 'library-document-reloaded', used: 0 }));
  show({ used: 1, renewable: true });
  mock.confirm.mockImplementationOnce(async () => {
    show({ used: 2, canWait: false });
    return 'confirm-clicked';
  });
  expect(await alarm()).toMatchObject({ result: 'renewed', seat: { used: 2 } });
  await alarm();
  expect(mock.confirm).toHaveBeenCalledTimes(2);
});

it('automatically retries a verified entry interruption once, then waits for explicit refresh', async () => {
  show({ renewable: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    mock.confirm.mockImplementationOnce(async target => {
      showEntry(target.attemptId);
      return 'confirm-clicked';
    });
  }
  expect(await connect()).toMatchObject({ status: 'entry', result: 'entry' });
  await request('refresh');
  expect(mock.reload).not.toHaveBeenCalled();
  expect(mock.confirm).toHaveBeenCalledOnce();

  installLibraryBridge();
  show({ renewable: true });
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'entry', result: 'entry' });
  expect(mock.reload).toHaveBeenCalledOnce();
  expect(mock.confirm).toHaveBeenCalledTimes(2);

  show({ renewable: true });
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'seat', entryRetryNeedsRefresh: true });
  expect(await alarm()).toMatchObject({ entryRetryNeedsRefresh: true });
  await request('connect');
  expect(mock.confirm).toHaveBeenCalledTimes(2);
  expect(await request('refresh')).toMatchObject({ result: 'renewed', seat: { used: 1 } });
  expect(mock.confirm).toHaveBeenCalledTimes(3);
});

it.each(['missing', 'different attempt', 'different document'] as const)(
  'retains the claim when entry evidence is %s',
  async cause => {
    show({ renewable: true });
    mock.confirm.mockImplementationOnce(async target => {
      showEntry(cause === 'missing' ? undefined : cause === 'different attempt' ? 'old-attempt' : target.attemptId,
        cause === 'different document' ? 'different-document' : undefined);
      return 'confirm-clicked';
    });
    expect(await connect()).toMatchObject({ status: 'entry', pending: 'checking', blocked: true });
    show({ renewable: true });
    pageChanged();
    expect(await alarm()).toMatchObject({ status: 'seat', pending: 'checking', blocked: true });
    expect(await alarm()).toMatchObject({ result: 'unknown', blocked: true });
    await request('refresh');
    expect(mock.confirm).toHaveBeenCalledOnce();
  },
);

it('preserves an uncertain round through tab closure, worker restart and a new reservation time', async () => {
  show({ renewable: true });
  mock.confirm.mockResolvedValueOnce(undefined);
  expect(await connect()).toMatchObject({ pending: 'checking', blocked: true });
  mock.onRemoved.mock.lastCall![0](100);
  expect(await request('status')).toEqual({ status: 'disconnected' });
  installLibraryBridge();
  show({ key: '바뀐 예약시각', renewable: true });
  expect(await connect()).toMatchObject({ status: 'seat', blocked: true });
  await request('refresh');
  expect(mock.confirm).toHaveBeenCalledOnce();
});

it('preserves official success while waiting for a new count and reservation time', async () => {
  show({ renewable: true });
  mock.confirm.mockImplementationOnce(async target => {
    page = { ...page!, renewedAttempt: target.attemptId };
    return 'confirm-clicked';
  });
  expect(await connect()).toMatchObject({ blocked: true, result: 'renewed', seat: { used: 0 } });
  expect(await tabRequest('status')).not.toHaveProperty('pending');
  show({ key: '갱신된 예약시각', used: 1, renewable: true });
  expect(await request('status')).toMatchObject({ result: 'renewed', seat: { key: '갱신된 예약시각', used: 1 } });
  expect(mock.confirm).toHaveBeenCalledOnce();
});

it.each(['login', 'entry', 'busy'] as const)('preserves the official %s screen during refresh', async status => {
  await connect();
  page = status === 'login'
    ? { documentId: 'login', status, loginPage: true }
    : { documentId: 'modal', status, account: 'patron-one' };
  expect(await request('refresh')).toMatchObject({ status });
  expect(mock.reload).not.toHaveBeenCalled();
  expect(mock.confirm).not.toHaveBeenCalled();
});

it('automatically starts after login in the linked tab only', async () => {
  page = { documentId: 'login', status: 'login', loginPage: true };
  expect(await connect()).toMatchObject({ status: 'login' });
  show({ renewable: true });
  pageChanged(101);
  expect(await request('status')).toMatchObject({ status: 'login' });
  pageChanged();
  expect(await request('status')).toMatchObject({ result: 'renewed', seat: { used: 1 } });
  expect(mock.create).toHaveBeenCalledOnce();
});

it('returns from the library home once after login', async () => {
  page = { documentId: 'login', status: 'login', loginPage: true };
  await connect();
  page = { documentId: 'home', account: 'patron-one', status: 'away' };
  mock.activate.mockImplementationOnce(async () => {
    show();
    return { id: 100, windowId: 9 };
  });
  pageChanged(100, 'https://oasis.ssu.ac.kr/');
  expect(await request('status')).toMatchObject({ status: 'seat', seat });
  expect(mock.activate).toHaveBeenCalledExactlyOnceWith(100, { url: reservationsUrl });
});

it('preserves account ownership through logout and requires a click to watch a different account', async () => {
  await connect();
  page = { documentId: 'login', status: 'login', loginPage: true };
  expect(await alarm()).toMatchObject({ status: 'login' });
  show({ renewable: true }, 'patron-two');
  expect(await alarm()).toMatchObject({ status: 'disconnected', result: 'changed' });
  await alarm();
  expect(mock.confirm).not.toHaveBeenCalled();
  mock.confirm.mockImplementationOnce(async () => {
    show({ used: 1 }, 'patron-two');
    return 'confirm-clicked';
  });
  await request('connect');
  expect(mock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ account: 'patron-two' }));
});

it('stops after leaving reservations and resumes only after explicit reconnection', async () => {
  await connect();
  page = { documentId: 'home', account: 'patron-one', status: 'away' };
  pageChanged(100, 'https://oasis.ssu.ac.kr/');
  expect(await request('status')).toMatchObject({ status: 'away' });
  show({ renewable: true });
  pageChanged();
  await alarm();
  expect(mock.confirm).not.toHaveBeenCalled();
  await request('connect');
  expect(mock.confirm).toHaveBeenCalledOnce();
});

it('disconnects when the connected tab closes', async () => {
  await connect();
  mock.onRemoved.mock.lastCall![0](100);
  show({ renewable: true });
  expect(await alarm()).toEqual({ status: 'disconnected' });
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.alarmClear).toHaveBeenCalledWith('library-renewal');
});

it('stops on navigation to a different site even without a content message', async () => {
  await connect();
  mock.onUpdated.mock.lastCall![0](100, { url: 'https://example.com/' }, { incognito: false });
  expect(await request('status')).toMatchObject({ status: 'away' });
  show({ renewable: true });
  pageChanged();
  await alarm();
  expect(mock.confirm).not.toHaveBeenCalled();
});

it('waits for the new document when refreshing and throttles foreground checks', async () => {
  page = { documentId: 'empty', account: 'patron-one', status: 'empty' };
  await connect();
  const stale = page;
  mock.reload.mockImplementationOnce(async () => {
    mock.send.mockResolvedValueOnce(stale);
    showReserved();
  });
  expect(await tabRequest('resume')).toMatchObject({ status: 'reserved' });
  await tabRequest('resume');
  expect(mock.reload).toHaveBeenCalledOnce();
  mock.reload.mockImplementationOnce(async () => { show(); });
  expect(await request('refresh')).toMatchObject({ status: 'seat', seat });
  expect(mock.reload).toHaveBeenCalledTimes(2);
});

it('shows load errors and reuses the same tab when the user reconnects', async () => {
  page = { documentId: 'stalled', account: 'patron-one', status: 'loading' };
  await request('connect');
  mock.send.mockImplementationOnce(async () => {
    now += 7000;
    return page;
  });
  expect(await request('status')).toMatchObject({ status: 'load-error' });
  mock.activate.mockImplementationOnce(async () => {
    show();
    return { id: 100, windowId: 9 };
  });
  expect(await request('connect')).toMatchObject({ status: 'loading' });
  expect(await request('status')).toMatchObject({ status: 'seat', seat });
  expect(mock.activate).toHaveBeenCalledExactlyOnceWith(100, { active: true, url: reservationsUrl });
});

it('limits requests to the popup or linked top-level document and isolates private windows', async () => {
  expect(await request('connect', 'https://canvas.ssu.ac.kr/')).toEqual({ status: 'error' });
  expect(await tabRequest('status')).toBeNull();
  await connect();
  expect(await tabRequest('status', { tab: { id: 101 } })).toBeNull();
  expect(await tabRequest('status', { tab: { id: 100, incognito: true } })).toBeNull();
  expect(await tabRequest('resume', { frameId: 1 })).toBeNull();
  expect(await tabRequest('resume', { url: 'https://oasis.ssu.ac.kr/login' })).toBeNull();
  expect(await tabRequest('status')).toMatchObject({ status: 'seat' });
  expect(mock.reload).not.toHaveBeenCalled();
  windowId = 4;
  expect(await request('status')).toEqual({ status: 'error' });
  mock.contexts.mockResolvedValue([{ documentId: 'private-popup', windowId: -1, incognito: false }]);
  mock.window.mockResolvedValue({ id: 4, incognito: true });
  expect(await request('status')).toEqual({ status: 'disconnected' });
  expect(await request('connect')).toMatchObject({ status: 'loading' });
  expect(mock.create).toHaveBeenLastCalledWith(expect.objectContaining({ windowId: 4 }));
});

it('retires completed claims only after a fresh empty list for the same patron', async () => {
  show({ renewable: true });
  expect(await connect()).toMatchObject({ result: 'renewed' });
  page = { status: 'empty', account: 'patron-one', documentId: 'empty' };
  pageChanged();
  expect(await request('status')).toMatchObject({ status: 'empty' });
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ blocked: true });
  page = { status: 'empty', account: 'patron-one', documentId: 'empty' };
  expect(await alarm()).toMatchObject({ status: 'empty' });
  installLibraryBridge();
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ result: 'renewed' });
  expect(mock.confirm).toHaveBeenCalledTimes(2);
});

it('resets the entry retry limit for a later booking with identical labels', async () => {
  show({ renewable: true });
  const interrupt = async (target: { attemptId: string }) => {
    showEntry(target.attemptId);
    return 'confirm-clicked';
  };
  mock.confirm.mockImplementationOnce(interrupt).mockImplementationOnce(interrupt);
  await connect();
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ status: 'entry' });
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ entryRetryNeedsRefresh: true });
  page = { status: 'empty', account: 'patron-one', documentId: 'empty' };
  await alarm();
  show({ renewable: true });
  expect(await alarm()).toMatchObject({ result: 'renewed' });
  expect(mock.confirm).toHaveBeenCalledTimes(3);
});

it('does not release an unresolved attempt on an empty list', async () => {
  mock.confirm.mockResolvedValueOnce(undefined);
  show({ renewable: true });
  await connect();
  await alarm();
  expect(await alarm()).toMatchObject({ result: 'unknown' });
  page = { status: 'empty', account: 'patron-one', documentId: 'empty' };
  await alarm();
  show({ renewable: true });
  expect(await request('refresh')).toMatchObject({ blocked: true });
  expect(mock.confirm).toHaveBeenCalledOnce();
});

it('reports a stopped confirmation and tries again on the next normal check', async () => {
  show({ renewable: true });
  mock.confirm.mockResolvedValueOnce('stopped');
  const view = await connect();
  expect(view).toMatchObject({ result: 'unavailable', blocked: false });
  expect(libraryNotice(view)).toBe('연장을 실행하지 못했습니다. 잠시 후 다시 시도합니다.');
  expect(await alarm()).toMatchObject({ result: 'renewed' });
  expect(mock.confirm).toHaveBeenCalledTimes(2);
});

it.each(['patron-one', 'patron-two'])('coordinates private confirmations for %s', async account => {
  show({ renewable: true });
  mock.confirm.mockResolvedValue('confirm-clicked');
  expect(await connect()).toMatchObject({ pending: 'checking' });
  installLibraryBridge();
  windowId = 4;
  mock.contexts.mockResolvedValue([{ documentId: 'private-popup', windowId: -1, incognito: false }]);
  mock.window.mockResolvedValue({ id: 4, incognito: true });
  mock.create.mockResolvedValue({ id: 200 });
  show({ renewable: true }, account);
  expect(await request('status')).toEqual({ status: 'disconnected' });
  const view = await connect();
  if (account === 'patron-one') {
    expect(view).toMatchObject({ blocked: true });
    await request('refresh');
    expect(mock.confirm).toHaveBeenCalledOnce();
  } else {
    expect(view).toMatchObject({ pending: 'checking' });
    expect(mock.confirm).toHaveBeenCalledTimes(2);
  }
});
