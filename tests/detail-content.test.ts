// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { assignmentBody } from '../src/ui/detail-content';
const source = 'https://canvas.ssu.ac.kr/courses/1/assignments/2';
it('preserves structured content and resolves image and attachment links without LMS script helpers', () => {
  const container = document.createElement('div');
  container.innerHTML = assignmentBody('<p><strong>Heading</strong></p><table><tr><td>Cell</td></tr></table><img src="/files/3/preview" alt="Fixture"><a href="/courses/1/files/4?wrap=1">Attachment</a>', source);
  expect(container.querySelector('strong')?.textContent).toBe('Heading'); expect(container.querySelector('td')?.textContent).toBe('Cell');
  expect(container.querySelector('img')?.src).toBe('https://canvas.ssu.ac.kr/files/3/preview');
  expect(container.querySelector('a')?.href).toBe('https://canvas.ssu.ac.kr/courses/1/files/4?wrap=1');
  expect(container.querySelector('a')?.target).toBe('_blank'); expect(container.querySelector('a')?.rel).toBe('noopener noreferrer');
});
it('removes active content, layout injection, unsafe URLs and named elements', () => {
  const container = document.createElement('div');
  container.innerHTML = assignmentBody('<script>alert(1)</script><style>body{display:none}</style><iframe src="https://example.com"></iframe><form><input name="x"></form><p id="outside" class="spinning" style="position:fixed" onclick="alert(1)">Text</p><a href="javascript:alert(1)">Unsafe</a><img src="data:text/html,unsafe" onerror="alert(1)"><a href="mailto:fixture@example.com">Mail</a>', source);
  expect(container.querySelector('script,style,iframe,form,input,[id],[class],[style],[onclick],[onerror],img')).toBeNull();
  expect(container.querySelector('a')?.hasAttribute('href')).toBe(false); expect(container.querySelectorAll('a')[1]?.href).toBe('mailto:fixture@example.com');
  expect(container.textContent).toContain('Text');
});

it('adds the Canvas preview icon to marked attachments and opens a file view instead of a download URL', () => {
  const container = document.createElement('div');
  container.innerHTML = assignmentBody('<p><a class="instructure_file_link instructure_scribd_file spinning" href="/courses/1/files/4/download?download_frd=1&amp;verifier=fixture-only">Fixture.pdf</a></p>', source);
  const links = [...container.querySelectorAll('a')];
  expect(links).toHaveLength(2); expect(links[0]!.className).toBe('');
  expect(links[0]!.href).toBe('https://canvas.ssu.ac.kr/courses/1/files/4/download?download_frd=1&verifier=fixture-only');
  expect(links[1]!.href).toBe('https://canvas.ssu.ac.kr/courses/1/files/4?verifier=fixture-only&wrap=1');
  expect(links[1]!.title).toBe('문서 미리 보기 (새 탭)'); expect(links.every(link => link.target === '_blank' && link.rel === 'noopener noreferrer')).toBe(true);
  const icon = links[1]!.querySelector('img')!;
  expect(icon.src).toBe('https://canvas.ssu.ac.kr/images/preview.png'); expect(icon.alt).toBe('문서 미리 보기');
  expect([icon.width, icon.height]).toEqual([16, 16]); expect(container.querySelector('[class="spinning"],iframe,button')).toBeNull();
});
it('does not mark ordinary or external links, disabled previews, empty links, or duplicate an existing preview', () => {
  const container = document.createElement('div');
  container.innerHTML = assignmentBody('<a href="/files/4">Ordinary</a><a class="instructure_scribd_file" href="https://example.com/files/4">External</a><a class="instructure_scribd_file inline_disabled" href="/files/4">Disabled</a><a class="instructure_scribd_file" href="javascript:alert(1)">Unsafe</a><a class="instructure_scribd_file" href="/files/4"></a><a class="instructure_scribd_file" href="/files/5?wrap=1">Fixture.pdf</a><a class="file_preview_link" href="/files/5?wrap=1"><img src="/images/preview.png" alt="문서 미리 보기"></a>', source);
  expect(container.querySelectorAll('.task-detail-file-preview')).toHaveLength(1);
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(container.querySelectorAll('[class]')).toHaveLength(1);
});
