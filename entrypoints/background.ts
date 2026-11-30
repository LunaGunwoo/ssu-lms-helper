import {readWire} from '../src/lms/read-wire';
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { handleReadyMessage } from '../src/messaging/ready';
import { isCanvasUrl } from '../src/messaging/ready';
import { PersonalWorker } from '../src/personal/worker';
import { handleOpenVideo } from '../src/messaging/open-video';
import { openMemoFile } from '../src/messaging/open-memo-file';
import { ReadBroker } from '../src/lms/read-broker';
import { academicDescriptor } from '../src/lms/shared-read';
import { z } from 'zod';
import { installLibraryBridge } from '../src/library/bridge';

export default defineBackground(() => {
  installLibraryBridge();
  let saving = Promise.resolve();
  const broker = new ReadBroker(entries => { saving = saving.catch(()=>{}).then(async()=>{await browser.storage.session.set({academicCache: entries});}); return saving; });
  const restored = browser.storage.session.get('academicCache').then(value => { if (Array.isArray(value.academicCache)) broker.restore(value.academicCache); }).catch(() => {});
  const policySchema = z.union([z.object({kind:z.literal('ttl')}), z.object({kind:z.enum(['manual','unlock']),demand:z.string().max(200)})]);
  const slots = new Map<string, string>();
  const queue: {key:string;peer:string; grant():void}[] = [];
  const drain = () => { while (slots.size < 3 && queue.length) { const next = queue.shift()!; slots.set(next.key,next.peer); next.grant(); } };
  const jobsSchema = z.array(z.object({key:z.string().max(200_000),descriptor:academicDescriptor})).max(1000);
  browser.runtime.onConnect.addListener(port => {
    const sender = port.sender;
    if (port.name !== 'academic-read-v1' || sender?.id !== browser.runtime.id || !sender.url || !isCanvasUrl(sender.url) || sender.tab?.id === undefined) { port.disconnect(); return; }
    const peer = crypto.randomUUID(); let registered = false, closed = false;
    let lease:ReturnType<typeof setTimeout>|undefined;
    const owned=new Set<string>();
    const renew=()=>{clearTimeout(lease);if(owned.size)lease=setTimeout(()=>port.disconnect(),60000);};
    port.onDisconnect.addListener(() => { closed=true; clearTimeout(lease); broker.disconnect(peer); for (const [key,owner] of slots) if (owner === peer) slots.delete(key); for (let i=queue.length-1;i>=0;i--) if(queue[i]!.peer === peer) queue.splice(i,1); drain(); });
    const wire=readWire(message=>port.postMessage(message), message => { void restored.then(() => {
      if(closed)return;
      if (message.type === 'register' && !registered) {
        const user = z.object({id:z.string().regex(/^[1-9]\d*$/),loginId:z.string().min(1).max(1000)}).parse(message.user);
        broker.connect(peer,{account:JSON.stringify([user.id,user.loginId,!!sender.tab?.incognito]),send:value=>{if(typeof value==='object' && value!==null && 'type' in value && value.type==='execute' && 'jobs' in value){for(const job of value.jobs as {token:string}[])owned.add(job.token);renew();}try {wire.send(value);}catch{}}}); registered = true;
      } else if(registered && message.type==='heartbeat') { renew();
      } else if (registered && message.type === 'permit') {
        const id = z.string().uuid().parse(message.id);
        queue.push({key:peer+id,peer,grant:()=>{try{port.postMessage({type:'permit',id});}catch{}}}); drain();
      } else if (registered && message.type === 'release') {
        slots.delete(peer+message.id); const index=queue.findIndex(item=>item.key===peer+message.id); if(index>=0)queue.splice(index,1); drain();
      } else if (registered && message.type === 'read') {
        const jobs = jobsSchema.parse(message.jobs);
        // The canonical key is derived from the validated descriptor, never trusted from callers.
        if (jobs.some(job => job.key !== JSON.stringify(job.descriptor))) throw new Error('INVALID_RESPONSE');
        broker.read(peer,z.string().parse(message.request),jobs,policySchema.parse(message.policy),message.metadata===undefined?undefined:z.object({termsKey:z.string().optional(),selected:z.array(z.string().regex(/^[1-9]\d*$/))}).parse(message.metadata));
      } else if (registered && message.type === 'finishBatch') {
        const results=z.array(z.object({token:z.string(),outcome:z.object({value:z.unknown().optional(),error:z.string().optional(),status:z.number().optional()}).passthrough(),cacheable:z.boolean()})).parse(message.results);
        broker.finishBatch(peer,results);for(const result of results)owned.delete(result.token);renew();
      } else if (registered && message.type === 'finish') {broker.finish(peer,message.token,message.outcome,message.cacheable === true);owned.delete(message.token);renew();}
      else if (registered && message.type === 'cancel') broker.cancel(peer,message.request);
    }).catch(() => port.disconnect()); },()=>port.disconnect());
    port.onMessage.addListener(message=>wire.receive(message));
    port.onDisconnect.addListener(()=>wire.clear());
  });
  const personal = new PersonalWorker();
  const peers = new Map<string, { tab: number; frame: number; user: unknown }>();
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (typeof message === 'object' && message && 'type' in message &&
        (message.type === 'LIBRARY_CARD' || message.type === 'LIBRARY_PAGE' || message.type === 'LIBRARY_TAB')) return;
    if (typeof message === 'object' && message && 'type' in message && message.type === 'OPEN_MEMO_FILE') {
      void openMemoFile('href' in message ? message.href : undefined, sender).then(sendResponse);
      return true;
    }
    if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'OPEN_VIDEO') {
      void handleOpenVideo(message, sender, browser.runtime.id, options => browser.tabs.create(options)).then(sendResponse);
      return true;
    }
    if (typeof message === 'object' && message !== null && 'type' in message && String(message.type).startsWith('PERSONAL_')) {
      if (sender.id !== browser.runtime.id || !sender.url || !isCanvasUrl(sender.url) || sender.tab?.id === undefined || sender.frameId === undefined) { sendResponse({ ok: false }); return; }
      const peer = { tab: sender.tab.id, frame: sender.frameId, user: 'user' in message ? message.user : null };
      peers.set(`${peer.tab}:${peer.frame}`, peer);
      const changed = () => { for (const [key, target] of peers) {
        const a = target.user as {id?:unknown;loginId?:unknown} | null, b = peer.user as {id?:unknown;loginId?:unknown} | null;
        if (!a || !b || a.id !== b.id || a.loginId !== b.loginId) continue;
        void browser.tabs.sendMessage(target.tab, { type: 'PERSONAL_CHANGED', user: peer.user }, { frameId: target.frame }).catch(() => peers.delete(key));
      } };
      void personal.handle(message, async (user, record) => {
        const result = await browser.tabs.sendMessage(sender.tab!.id!, { type: 'PERSONAL_EXECUTE', user, record }, { frameId: sender.frameId! });
        if (!result?.ok) throw new Error(result?.code ?? 'REQUEST_FAILED');
        return result.records;
      }, changed).then(data => {
        sendResponse({ ok: true, data });
        if (message.type === 'PERSONAL_SET') changed();
      }, () => sendResponse({ ok: false }));
      return true;
    }
    sendResponse(handleReadyMessage(message, sender, browser.runtime.id));
  });
});
