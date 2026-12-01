import { watchCourseTitleDestination, type CourseTitleDestination } from '../course-title-setting';
import { learningListLink, readVideoTools } from './source-links';

const titleSelector = 'p.xnscc-header-title';
const marker = 'data-ssu-lms-course-title-link';
const linkSelector = `a[${marker}]`;
const homePath = /^\/courses\/([1-9]\d*)\/?$/;
const canvasOrigin = 'https://canvas.ssu.ac.kr';

function readCardLinks(title: Element, section: Element) {
  const header = title.closest('.xnscc-header');
  if (!header || !section.contains(header)) return null;
  const links = Array.from(header.querySelectorAll<HTMLAnchorElement>(`a[href]:not([${marker}])`));
  const home = links.find(link =>
    (link.getAttribute('aria-label') || link.textContent || '').trim().startsWith('과목 홈 바로가기'),
  );
  if (!home) return null;
  try {
    const url = new URL(home.href);
    const courseId = homePath.exec(url.pathname)?.[1];
    if (!courseId || url.origin !== canvasOrigin || url.username || url.password) return null;
    return { home: url.href, courseId, links };
  } catch {
    return null;
  }
}

export function startCourseTitleLinks(section: Element): () => void {
  const doc = section.ownerDocument;
  const controller = new AbortController();
  let destination: CourseTitleDestination = 'home';
  const style = doc.createElement('style');
  style.textContent = `
    ${titleSelector} > ${linkSelector} { color: inherit; text-decoration: none; }
    ${titleSelector} > ${linkSelector}:is(:hover, :focus-visible) { text-decoration: underline; }
  `;
  doc.head.append(style);

  const refresh = () => {
    const toolId = destination === 'weekly' ? readVideoTools(doc).moduleBuilderToolId : null;
    for (const title of section.querySelectorAll(titleSelector)) {
      const current = title.querySelector<HTMLAnchorElement>(`:scope > ${linkSelector}`);
      const card = readCardLinks(title, section);
      if (!card || title.closest('a, button, [role="link"], [role="button"]')) {
        if (current) current.replaceWith(...current.childNodes);
        continue;
      }
      const weekly = learningListLink(card.courseId, toolId);
      const href = weekly && card.links.some(link => link.href === weekly) ? weekly : card.home;
      if (current) {
        if (current.href !== href) current.href = href;
      } else if (title.childNodes.length === 1 && title.firstChild?.nodeType === Node.TEXT_NODE) {
        const anchor = doc.createElement('a');
        anchor.setAttribute(marker, '');
        anchor.href = href;
        anchor.target = '_top';
        anchor.append(title.firstChild);
        title.append(anchor);
      }
    }
  };
  const observer = new MutationObserver(refresh);
  observer.observe(section, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['href'],
  });
  refresh();
  void watchCourseTitleDestination(controller.signal, value => {
    if (destination === value) return;
    destination = value;
    refresh();
  }).catch(() => {});
  return () => {
    controller.abort();
    observer.disconnect();
    style.remove();
    for (const link of section.querySelectorAll(linkSelector)) link.replaceWith(...link.childNodes);
  };
}
