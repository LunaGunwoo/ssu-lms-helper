import type { PersonalSnapshot } from '../personal/model';

export type VideoLinkContext = {
  courses: ReadonlyMap<string, boolean | undefined>;
  courseBuilderToolId: string | null;
  moduleBuilderToolId: string | null;
};
const positiveId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const sectionId = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value);
const routeId = (value: string) => Number.isSafeInteger(Number(value)) ? Number(value) : value;
export function readVideoTools(doc: Document) {
  const root = doc.getElementById('root');
  const read = (name: string) => { const value = root?.getAttribute(`data-${name}`); return positiveId(value) ? value : null; };
  return { courseBuilderToolId: read('course_builder_tool_id'), moduleBuilderToolId: read('module_builder_tool_id') };
}
export function learningListLink(courseId: string, toolId: string | null) {
  return positiveId(courseId) && positiveId(toolId) ? `https://canvas.ssu.ac.kr/courses/${courseId}/external_tools/${toolId}` : null;
}
export function moduleItemLink(courseId: string, moduleItemId: string, toolId: string) {
  const returnUrl = learningListLink(courseId, toolId);
  return returnUrl && positiveId(moduleItemId)
    ? `https://canvas.ssu.ac.kr/courses/${courseId}/modules/items/${moduleItemId}?${new URLSearchParams({ return_url: new URL(returnUrl).pathname })}` : null;
}
export function videoLocator(source: Pick<PersonalSnapshot, 'key' | 'courseId' | 'type'>) {
  if (source.type !== '동영상' || !positiveId(source.courseId) || !source.key.startsWith('video:')) return null;
  try {
    const locator: unknown = JSON.parse(source.key.slice(6));
    if (!Array.isArray(locator) || locator.length !== 5 || locator[0] !== source.courseId || !positiveId(locator[3]) || locator[4] !== null && typeof locator[4] !== 'boolean') return null;
    return { courseId: source.courseId, sectionId: locator[1] as unknown, unitId: locator[2] as unknown, componentId: locator[3] };
  } catch { return null; }
}
export function sourceLink(source: Pick<PersonalSnapshot, 'key' | 'courseId' | 'type' | 'quizId'>, context?: VideoLinkContext) {
  const courseHref = `https://canvas.ssu.ac.kr/courses/${source.courseId}`;
  if (source.type === '퀴즈' && positiveId(source.quizId)) return { href: `${courseHref}/quizzes/${source.quizId}`, note: '' };
  if (source.type === '과제' || source.type === '퀴즈') return { href: `${courseHref}/assignments/${source.key.split(':')[2]}`, note: '' };
  // Canvas videos need a module-item lookup on click. Never present the attendance tool as a direct video link.
  const unresolved = { href: '', note: '' };
  const locator = videoLocator(source), toolId = context?.courseBuilderToolId;
  if (context?.courses.get(source.courseId) !== false || !positiveId(toolId) || !locator || !sectionId(locator.sectionId) || !sectionId(locator.unitId)) return unresolved;
  const component = { section_id: routeId(locator.sectionId), unit_id: routeId(locator.unitId), component_id: routeId(locator.componentId) };
  const query = new URLSearchParams({ component_info: JSON.stringify(component), target: 'web' });
  return { href: `https://canvas.ssu.ac.kr/learningx/redirect/courses/${source.courseId}/external_tools/${toolId}?${query}`, note: '' };
}
