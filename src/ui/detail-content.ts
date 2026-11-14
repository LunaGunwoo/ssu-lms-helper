import DOMPurify from 'dompurify';

export function assignmentBody(html: string, sourceUrl: string): string {
  const fragment = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true }, RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'audio', 'video'],
    FORBID_ATTR: ['style', 'id', 'name', 'srcset'],
  });
  const previews = [...fragment.querySelectorAll<HTMLAnchorElement>('a.instructure_scribd_file:not(.inline_disabled):not(.no_preview)')]
    .filter(link => link.textContent?.trim());
  const existingPreviews = new Map(previews.map(link => [link, link.nextElementSibling?.matches('a.file_preview_link') ? link.nextElementSibling : null]));
  for (const element of fragment.querySelectorAll('a[href], img')) {
    const attribute = element.tagName === 'A' ? 'href' : 'src';
    try {
      const url = new URL(element.getAttribute(attribute) ?? '', sourceUrl);
      const allowed = ['https:', 'http:'].includes(url.protocol) || attribute === 'href' && ['mailto:', 'tel:'].includes(url.protocol);
      if (!allowed || !element.getAttribute(attribute)) throw new Error();
      element.setAttribute(attribute, url.href);
      if (attribute === 'href') { element.setAttribute('target', '_blank'); element.setAttribute('rel', 'noopener noreferrer'); }
    } catch { if (attribute === 'src') element.remove(); else element.removeAttribute('href'); }
  }
  // Canvas file markers are read only after sanitizing; page classes never reach the panel.
  for (const element of fragment.querySelectorAll('[class]')) element.removeAttribute('class');
  for (const link of previews) {
    const href = link.getAttribute('href');
    if (!href) continue;
    const url = new URL(href);
    const filePath = /^\/(?:courses\/[1-9]\d*\/)?files\/[1-9]\d*(?:\/(?:download|preview))?\/?$/;
    if (url.origin !== 'https://canvas.ssu.ac.kr' || !filePath.test(url.pathname)) continue;
    const existing = existingPreviews.get(link);
    if (existing instanceof HTMLAnchorElement && existing.href === href) existing.remove();
    url.pathname = url.pathname.replace(/\/(?:download|preview)\/?$/, '');
    url.searchParams.delete('download'); url.searchParams.delete('download_frd'); url.searchParams.set('wrap', '1');
    const preview = document.createElement('a');
    preview.className = 'task-detail-file-preview'; preview.href = url.href;
    preview.target = '_blank'; preview.rel = 'noopener noreferrer';
    preview.title = '문서 미리 보기 (새 탭)'; preview.setAttribute('aria-label', preview.title);
    const icon = document.createElement('img');
    icon.src = 'https://canvas.ssu.ac.kr/images/preview.png'; icon.alt = '문서 미리 보기'; icon.width = 16; icon.height = 16;
    preview.append(icon); link.after(preview);
  }
  const container = document.createElement('div'); container.append(fragment);
  return container.innerHTML;
}
