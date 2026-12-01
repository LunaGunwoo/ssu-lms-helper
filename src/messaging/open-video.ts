import { z } from 'zod';
import { isCanvasUrl } from './ready';
import { moduleItemLink } from '../lms/source-links';

const id = z.string().regex(/^[1-9]\d*$/);
const messageSchema = z.strictObject({ type: z.literal('OPEN_VIDEO'), courseId: id, moduleItemId: id, toolId: id });
type VideoSender = { id?: string | undefined; url?: string | undefined; tab?: { id?: number | undefined; windowId?: number | undefined } | undefined; frameId?: number | undefined };

export async function handleOpenVideo(input: unknown, sender: VideoSender, extensionId: string, createTab: (options: { url: string; windowId: number }) => Promise<unknown>) {
  const parsed = messageSchema.safeParse(input);
  const validIndex = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  if (!parsed.success || !extensionId || sender.id !== extensionId || !sender.url || !isCanvasUrl(sender.url) ||
    !validIndex(sender.tab?.id) || !validIndex(sender.tab.windowId) || !validIndex(sender.frameId)) return { ok: false };
  const { courseId, moduleItemId, toolId } = parsed.data;
  try {
    await createTab({ url: moduleItemLink(courseId, moduleItemId, toolId)!, windowId: sender.tab.windowId });
    return { ok: true };
  } catch { return { ok: false }; }
}
