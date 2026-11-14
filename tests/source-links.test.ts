// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { learningListLink, moduleItemLink, readVideoTools, sourceLink, type VideoLinkContext } from '../src/lms/source-links';
import { emptySection, personalRows, videoSection, type PanelState } from '../src/ui/model';
import { personalRecordSchema } from '../src/personal/model';

const key = (section: string | null = '20', unit: string | null = '30', generated: boolean | null = false) => `video:${JSON.stringify(['1', section, unit, '101', generated])}`;
const source = { key: key(), courseId: '1', type: '동영상' as const };
const context = (mode: boolean | undefined): VideoLinkContext => ({ courses: new Map([['1', mode]]), courseBuilderToolId: '70', moduleBuilderToolId: '90' });
afterEach(() => { document.body.innerHTML = ''; });

it('reads only validated tool IDs from the LMS root instead of guessing installation IDs', () => {
  document.body.innerHTML = '<div id="root" data-course_builder_tool_id="70" data-module_builder_tool_id="90" data-lecture_attendance_tool_id="80"></div>';
  expect(readVideoTools(document)).toEqual({ courseBuilderToolId: '70', moduleBuilderToolId: '90' });
  document.getElementById('root')!.setAttribute('data-course_builder_tool_id', '70/other');
  document.getElementById('root')!.removeAttribute('data-module_builder_tool_id');
  expect(readVideoTools(document)).toEqual({ courseBuilderToolId: null, moduleBuilderToolId: null });
});
it.each([true, false])('preserves the legacy route regardless of the generated flag: generated=%s', generated => {
  const link = sourceLink({ ...source, key: key('0', '0', generated) }, context(false));
  const url = new URL(link.href);
  expect(url.pathname).toBe('/learningx/redirect/courses/1/external_tools/70');
  expect(JSON.parse(url.searchParams.get('component_info')!)).toEqual({ section_id: 0, unit_id: 0, component_id: 101 });
  expect(url.searchParams.get('target')).toBe('web'); expect(link.note).toBe('');
});
it('requires lookup for Canvas and unknown modes rather than advertising an attendance or course link', () => {
  for (const mode of [true, undefined]) expect(sourceLink(source, context(mode))).toEqual({ href: '', note: '' });
  const url = new URL(moduleItemLink('1', '1001', '90')!);
  expect(url.pathname).toBe('/courses/1/modules/items/1001');
  expect(url.searchParams.get('return_url')).toBe('/courses/1/external_tools/90');
  expect(learningListLink('1', '90')).toBe('https://canvas.ssu.ac.kr/courses/1/external_tools/90');
  expect(learningListLink('1', null)).toBeNull();
  expect(moduleItemLink('../1', '1001', '90')).toBeNull();
  expect(moduleItemLink('1', '0', '90')).toBeNull();
});
it('does not round identifiers larger than the JavaScript safe integer range', () => {
  const link = sourceLink({ ...source, key: key().replace('"101"', '"9007199254740993"') }, context(false));
  expect(JSON.parse(new URL(link.href).searchParams.get('component_info')!).component_id).toBe('9007199254740993');
});
it.each(['mode', 'tool', 'section', 'course', 'key', 'component', 'generated'] as const)('does not fabricate a direct link when its locator is unconfirmed: %s', scenario => {
  const links = context(scenario === 'mode' ? undefined : false);
  if (scenario === 'tool') links.courseBuilderToolId = '0';
  const candidate = { ...source, key: scenario === 'section' ? key(null) : scenario === 'course' ? key().replace('"1"', '"2"') : scenario === 'key' ? 'video:invalid' : scenario === 'component' ? key().replace('"101"', '"0"') : scenario === 'generated' ? key().replace('false', '"false"') : key() };
  expect(sourceLink(candidate, links)).toEqual({ href: '', note: '' });
});
it('resolves current videos and archived handled snapshots identically without changing the stored format', () => {
  const videos = videoSection({ status: 'confirmed', checkedAt: 0, items: [{ courseId: '1', courseName: 'Fixture course', title: 'Fixture video', componentId: '101', sectionId: '20', unitId: '30', generatedFromLectureContent: false, due: { kind: 'none' }, mediaType: 'movie' }] });
  const snapshot = { ...source, termId: '10', courseName: 'Fixture course', title: 'Fixture video', due: { kind: 'none' } };
  const record = personalRecordSchema.parse({ schemaVersion: 1, value: 'handled', mutationId: '550e8400-e29b-41d4-a716-446655440000', updatedAt: '2026-11-14T00:00:00Z', snapshot });
  const state: PanelState = { busy: false, message: '', assignments: emptySection('confirmed'), videos, videoLinks: context(true), personal: { status: 'saved', pending: 0, records: [record] } };
  const current = personalRows(state).handled[0]!;
  const archived = personalRows({ ...state, videos: emptySection('confirmed') }).handled[0]!;
  expect(current.href).toBe(sourceLink(source, context(true)).href); expect(archived.href).toBe(current.href);
  expect(archived.note).toContain('마지막 확인'); expect(archived.note).not.toContain('영상 링크 확인 불가');
  expect(personalRows({ ...state, videoLinks: context(undefined) }).handled[0]!.href).toBe('');
  expect(sourceLink({ key: 'assignment:1:2', courseId: '1', type: '과제' })).toEqual({ href: 'https://canvas.ssu.ac.kr/courses/1/assignments/2', note: '' });
  expect(personalRecordSchema.parse(record)).toEqual(record);
});
