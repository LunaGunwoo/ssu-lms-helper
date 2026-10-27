import { defineContentScript } from 'wxt/utils/define-content-script';
import { waitForDashboard } from '../src/dashboard';
import { isCanvasUrl, PAGE_MATCHES } from '../src/messaging/ready';
import { reportReady } from '../src/messaging/report-ready';
import { reportCurrentUser } from '../src/lms/current-user';
import { reportTermScope } from '../src/lms/terms';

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
        void reportCurrentUser(ctx.signal).then(user => {
          if (user && !ctx.isInvalid) return reportTermScope(user, document, ctx.signal);
        });
      }, ctx.signal);
    };
    ctx.addEventListener(window, 'wxt:locationchange', detect);
    detect();
  },
});
