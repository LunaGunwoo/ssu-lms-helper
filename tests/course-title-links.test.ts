// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { startCourseTitleLinks } from '../src/lms/course-title-links';
import type { CourseTitleDestination } from '../src/course-title-setting';

const settings = vi.hoisted(() => ({
  watch: vi.fn(),
}));
vi.mock('../src/course-title-setting', () => ({ watchCourseTitleDestination: settings.watch }));

function card(id: string, weeklyId: string, toolId = '71') {
  return `<article class="xnscc-header">
    <p class="xnscc-header-title">예시 과목 ${id}</p>
    <a href="https://canvas.ssu.ac.kr/courses/${weeklyId}/external_tools/${toolId}">동영상</a>
    <a href="https://canvas.ssu.ac.kr/courses/${id}">과목 홈 바로가기</a>
  </article>`;
}

it('updates links in place, falls back for a mismatched tool or course, and handles new cards', async () => {
  document.body.innerHTML = `
    <div id="root" data-module_builder_tool_id="71">
      <div class="xn-main-section">${card('11', '11')}${card('12', '11')}${card('13', '13', '2')}</div>
    </div>
  `;
  const section = document.querySelector('.xn-main-section')!;
  let change!: (value: CourseTitleDestination) => void;
  settings.watch.mockImplementation(async (_signal, changed) => { change = changed; });
  const stop = startCourseTitleLinks(section);
  const titleLinks = () => [...section.querySelectorAll<HTMLAnchorElement>('.xnscc-header-title a')];
  const targets = () => titleLinks().map(link => new URL(link.href).pathname);
  try {
    expect(targets()).toEqual(['/courses/11', '/courses/12', '/courses/13']);
    expect(titleLinks().every(link => link.target === '_top')).toBe(true);
    change('weekly');
    expect(targets()).toEqual(['/courses/11/external_tools/71', '/courses/12', '/courses/13']);
    section.innerHTML = card('14', '14');
    await vi.waitFor(() => expect(targets()).toEqual(['/courses/14/external_tools/71']));
    section.querySelector('a[href$="/courses/14"]')?.setAttribute('href', 'https://example.com/courses/14');
    await vi.waitFor(() => expect(titleLinks()).toHaveLength(0));
  } finally {
    stop();
    document.body.innerHTML = '';
  }
  expect(settings.watch.mock.calls[0]?.[0].aborted).toBe(true);
});
