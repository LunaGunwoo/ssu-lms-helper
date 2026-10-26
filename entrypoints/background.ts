import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { handleReadyMessage } from '../src/messaging/ready';

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    sendResponse(handleReadyMessage(message, sender, browser.runtime.id));
  });
});
