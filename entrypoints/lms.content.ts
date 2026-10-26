import { defineContentScript } from 'wxt/utils/define-content-script';
import { waitForDashboard } from '../src/dashboard';
import { isCanvasUrl, PAGE_MATCHES } from '../src/messaging/ready';
import { reportReady } from '../src/messaging/report-ready';
import { reportCurrentUser } from '../src/lms/current-user';

export default defineContentScript({
  matches: PAGE_MATCHES,
  allFrames: true,
  runAt: 'document_idle',
  world: 'ISOLATED',
  main(ctx) {
    if (!isCanvasUrl(location.href)) return;

    let initialized = false;
    let stopDetection = () => {};
    const detect = () => {
      if (initialized || ctx.isInvalid) return;
      stopDetection();
      stopDetection = waitForDashboard(document, () => {
        initialized = true;
        void reportReady();
        void reportCurrentUser(ctx.signal);
      }, ctx.signal);
    };
    ctx.addEventListener(window, 'wxt:locationchange', detect);
    detect();
  },
});
