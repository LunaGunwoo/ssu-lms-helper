import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { DebugPopup } from '../../src/ui/debug-popup';
import { LibrarySeatCard, type LibraryCommand } from '../../src/ui/library-seat-card';
import './style.css';

const library: LibraryCommand = (action, target) => browser.runtime.sendMessage({
  type: 'LIBRARY_CARD', action, key: target?.key, used: target?.used,
});

createRoot(document.getElementById('root')!).render(
  <main>
    <LibrarySeatCard command={library} />
    <details className="lms-settings">
      <summary>LMS 설정</summary>
      <DebugPopup />
    </details>
  </main>,
);
