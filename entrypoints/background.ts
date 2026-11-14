import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { handleReadyMessage } from '../src/messaging/ready';
import { isCanvasUrl } from '../src/messaging/ready';
import { PersonalWorker } from '../src/personal/worker';
import { handleOpenVideo } from '../src/messaging/open-video';

export default defineBackground(() => {
  const personal = new PersonalWorker();
  const peers = new Map<string, { tab: number; frame: number; user: unknown }>();
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'OPEN_VIDEO') {
      void handleOpenVideo(message, sender, browser.runtime.id, options => browser.tabs.create(options)).then(sendResponse);
      return true;
    }
    if (typeof message === 'object' && message !== null && 'type' in message && String(message.type).startsWith('PERSONAL_')) {
      if (sender.id !== browser.runtime.id || !sender.url || !isCanvasUrl(sender.url) || sender.tab?.id === undefined || sender.frameId === undefined) { sendResponse({ ok: false }); return; }
      const peer = { tab: sender.tab.id, frame: sender.frameId, user: 'user' in message ? message.user : null };
      peers.set(`${peer.tab}:${peer.frame}`, peer);
      const changed = () => { for (const [key, target] of peers) {
        void browser.tabs.sendMessage(target.tab, { type: 'PERSONAL_CHANGED', user: peer.user }, { frameId: target.frame }).catch(() => peers.delete(key));
      } };
      void personal.handle(message, async (user, record) => {
        const result = await browser.tabs.sendMessage(sender.tab!.id!, { type: 'PERSONAL_EXECUTE', user, record }, { frameId: sender.frameId! });
        if (!result?.ok) throw new Error(result?.code ?? 'REQUEST_FAILED');
        return result.records;
      }, changed).then(data => {
        sendResponse({ ok: true, data });
        if (message.type !== 'PERSONAL_READ') changed();
      }, () => sendResponse({ ok: false }));
      return true;
    }
    sendResponse(handleReadyMessage(message, sender, browser.runtime.id));
  });
});
