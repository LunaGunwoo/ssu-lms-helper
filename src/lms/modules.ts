import { z } from 'zod';
import { getLearningXJson, lmsIdSchema, LmsRequestError } from './client';
import { booleanSchema, dateSchema } from './values';

const modulesSchema = z.array(z.object({ module_items: z.array(z.unknown()) }));
const itemSchema = z.object({ content_type: z.string(), content_data: z.unknown().optional() });
const attendanceContentSchema = z.object({
  use_attendance: z.boolean(),
  item_content_type: z.unknown().optional(),
  item_content_data: z.unknown().optional(),
});
const mediaSchema = z.object({ content_type: z.string() });
const mediaTypeSchema = z.enum(['movie', 'mp4', 'everlec', 'readystream']);
const attendanceSchema = z.enum(['attendance', 'late', 'absent', 'none', 'excused', 'unknown']).catch('unknown');
const videoSchema = z.object({
  title: z.string().trim().min(1),
  module_item_id: lmsIdSchema.optional(),
  content_id: z.unknown().optional(),
  completed: booleanSchema,
  completion_determinable: booleanSchema,
  attendance_status: attendanceSchema,
  content_data: z.object({
    item_id: z.unknown().optional(),
    course_id: lmsIdSchema.optional(),
    due_at: dateSchema,
    unlock_at: dateSchema,
    published: booleanSchema,
    opened: booleanSchema,
  }),
});

export type Video = {
  id: string;
  courseId: string;
  title: string;
  due: z.infer<typeof dateSchema>;
  unlock: z.infer<typeof dateSchema>;
  published: boolean | null;
  accessAllowed: boolean | null;
  completed: boolean | null;
  completionDeterminable: boolean | null;
  attendanceStatus: z.infer<typeof attendanceSchema>;
  mediaType: z.infer<typeof mediaTypeSchema>;
  moduleItemIds: string[];
};
export type VideoResult = { items: Video[]; invalidItems: number; unsupportedItems: number; unknownItems: number };

export async function getVideos(courseId: string, signal: AbortSignal): Promise<VideoResult> {
  signal.throwIfAborted();
  const id = lmsIdSchema.safeParse(courseId);
  if (!id.success) throw new LmsRequestError('INVALID_RESPONSE');
  const data = await getLearningXJson(`/learningx/api/v1/courses/${id.data}/modules?include_detail=true`, signal);
  signal.throwIfAborted();
  const modules = modulesSchema.safeParse(data);
  if (!modules.success) throw new LmsRequestError('INVALID_RESPONSE');
  const items = new Map<string, Video>();
  const result: VideoResult = { items: [], invalidItems: 0, unsupportedItems: 0, unknownItems: 0 };
  for (const module of modules.data) {
    for (const input of module.module_items) {
      const item = itemSchema.safeParse(input);
      if (!item.success) { result.invalidItems++; continue; }
      if (item.data.content_type !== 'attendance_item') continue;
      const content = attendanceContentSchema.safeParse(item.data.content_data);
      if (!content.success) { result.invalidItems++; continue; }
      if (!content.data.use_attendance) continue;
      if (content.data.item_content_type !== 'commons') { result.unsupportedItems++; continue; }
      const media = mediaSchema.safeParse(content.data.item_content_data);
      if (media.success && media.data.content_type === 'pdf') continue;
      const mediaType = mediaTypeSchema.safeParse(media.success ? media.data.content_type : undefined);
      if (!mediaType.success) { result.unsupportedItems++; continue; }
      const parsed = videoSchema.safeParse(input);
      if (!parsed.success) { result.invalidItems++; continue; }
      const source = parsed.data;
      const details = source.content_data;
      const sourceId = lmsIdSchema.safeParse(details.item_id ?? source.content_id);
      if (!sourceId.success || (details.course_id !== undefined && details.course_id !== id.data)) {
        result.invalidItems++;
        continue;
      }
      const existing = items.get(sourceId.data);
      if (existing) {
        if (source.module_item_id && !existing.moduleItemIds.includes(source.module_item_id)) existing.moduleItemIds.push(source.module_item_id);
        continue;
      }
      const video: Video = {
        id: sourceId.data, courseId: id.data, title: source.title,
        due: details.due_at, unlock: details.unlock_at,
        published: details.published, accessAllowed: details.opened,
        completed: source.completed, completionDeterminable: source.completion_determinable,
        attendanceStatus: source.attendance_status, mediaType: mediaType.data,
        moduleItemIds: source.module_item_id ? [source.module_item_id] : [],
      };
      items.set(video.id, video);
      if (video.due.kind === 'unknown' || video.unlock.kind === 'unknown' || video.published === null ||
        video.accessAllowed === null || video.completed === null || video.completionDeterminable === null || video.attendanceStatus === 'unknown') {
        result.unknownItems++;
      }
    }
  }
  result.items = [...items.values()];
  return result;
}
