// Only normalized academic data crosses this boundary. Authentication stays in Canvas.
export type ReadPolicy = {kind: 'ttl'} | {kind: 'manual' | 'unlock'; demand: string};
export type MetadataContext = {termsKey?:string|undefined; selected:string[]};
export type ReadJob = {key: string; descriptor: unknown};
export type ReadOutcome = {value?: unknown; error?: string|undefined; status?: number|undefined; validated?:boolean; checkedAt?:number; proofId?:string; cached?:boolean};
type Entry = {value: unknown; started: number; used: number; bytes: number; demand?:string};
type Pending = {token: string; started: number; owner: string; ownerRequest:string; waiters: Set<string>; generation: number; demand:string; job:ReadJob};
export type BrokerPeer = {send(message: unknown): void; account: string};
export class ReadBroker {
  private contexts = new Map<string,MetadataContext>();
  private remaining = new Map<string,number>();
  private cache = new Map<string, Entry>();
  private pending = new Map<string, Pending>();
  private generations = new Map<string, number>();
  private peers = new Map<string, BrokerPeer>();
  private manual = new Map<string, {at:number; demand:string}>();
  private demands = new Map<string,string>();
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(private persist: (entries: [string, Entry][]) => Promise<void> = async () => {}, private now = Date.now) {}
  restore(entries: [string, Entry][]) {
    for (const [key, value] of entries) if (value && Number.isFinite(value.started) && this.now() - value.started < 600_000) this.cache.set(key, value);
  }
  connect(id: string, peer: BrokerPeer) { this.peers.set(id, peer); }
  private key(peer: string, key: string) { return JSON.stringify([this.peers.get(peer)!.account, key]); }
  read(peer: string, request: string, jobs: ReadJob[], policy: ReadPolicy, metadata?:MetadataContext) {
    if(metadata){const id=JSON.stringify([peer,request]);this.contexts.set(id,metadata);this.remaining.set(id,jobs.length);}
    const execute: {key: string; descriptor: unknown; token: string}[] = [];
    const account = this.peers.get(peer)!.account;
    let demand = policy.kind === 'ttl' ? 'ttl' : `${policy.kind}:${policy.demand}`;
    if (policy.kind === 'manual') {
      const input = JSON.stringify([account,policy.demand]);
      const recent = this.manual.get(account);
      demand = this.demands.get(input) ?? (recent && (this.now() - recent.at < 5000 || [...this.pending.values()].some(p => p.demand === recent.demand && this.peers.get(p.owner)?.account === account)) ? recent.demand : demand);
      if (!this.demands.has(input)) {
        this.demands.set(input,demand);
        if (recent?.demand !== demand) this.manual.set(account,{at:this.now(),demand});
      }
    }
    // Reserve the entire batch before dispatching: overlapping scopes cannot deadlock.
    for (const job of jobs) {
      const key = this.key(peer, job.key), cached = this.cache.get(key), active = this.pending.get(key);
      const generation = demand;
      const waiter = JSON.stringify([peer, request, job.key]);
      if (cached && this.now() - cached.started < 600_000 && (policy.kind === 'ttl' || cached.demand === generation)) {
        cached.used = this.now(); this.deliver(waiter, {value: cached.value,checkedAt:cached.started,cached:true,proofId:crypto.randomUUID()}); continue;
      }
      const flightKey = JSON.stringify([key, generation]);
      const flight = this.pending.get(flightKey) ?? (policy.kind === 'ttl' ? active : undefined);
      if (flight) { flight.waiters.add(waiter); continue; }
      const next = (this.generations.get(key) ?? 0) + 1;
      this.generations.set(key, next);
      const pending = {token: crypto.randomUUID(), started: this.now(), owner: peer, ownerRequest:request, waiters: new Set([waiter]), generation: next, demand,job};
      this.pending.set(flightKey, pending); this.pending.set(key, pending);
      execute.push({...job, token: pending.token});
    }
    if (execute.length) this.peers.get(peer)?.send({type: 'execute', jobs: execute,request,metadata});
  }
  finish(peer: string, token: string, outcome: ReadOutcome, cacheable: boolean) {
    const found = [...this.pending].find(([, value]) => value.token === token && value.owner === peer);
    if (!found) return;
    const pending = found[1];
    const aliases = [...this.pending].filter(([, value]) => value === pending).map(([key]) => key);
    const key = aliases.find(key => this.generations.has(key));
    if (key && cacheable && !outcome.error && this.generations.get(key) === pending.generation) this.commit(key,pending,outcome);
    for (const alias of aliases) this.pending.delete(alias);
    for (const waiter of pending.waiters) this.deliver(waiter, {...outcome,proofId:pending.token,checkedAt:pending.started, validated:JSON.parse(waiter)[0] === peer});
  }
  finishBatch(peer:string, results:{token:string;outcome:ReadOutcome;cacheable:boolean}[]) {
    for(const result of results)this.finish(peer,result.token,result.outcome,result.cacheable);
  }
  private commit(key:string,pending:Pending,outcome:ReadOutcome) {
      const bytes = new TextEncoder().encode(JSON.stringify([key,{value:outcome.value,started:pending.started,used:this.now(),bytes:0,demand:pending.demand}])).length + 32;
      if (bytes <= 4 * 1024 * 1024) {
        this.cache.set(key, {value: outcome.value, started: pending.started, used: this.now(), bytes,demand:pending.demand});
        let size = [...this.cache.values()].reduce((n, entry) => n + entry.bytes, 0);
        for (const [oldKey, entry] of [...this.cache].sort((a,b) => a[1].used - b[1].used)) {
          if (size <= 4 * 1024 * 1024) break;
          this.cache.delete(oldKey); size -= entry.bytes;
        }
        clearTimeout(this.persistTimer);
        this.persistTimer=setTimeout(()=>{void this.persist([...this.cache]).catch(()=>{});},25);
      }
  }
  private deliver(waiter: string, outcome: ReadOutcome) {
    const [peer, request, key] = JSON.parse(waiter) as string[];
    this.peers.get(peer!)?.send({type: 'result', request, key, outcome});
    const id=JSON.stringify([peer,request]),left=this.remaining.get(id);
    if(left!==undefined){if(left<=1){this.remaining.delete(id);this.contexts.delete(id);}else this.remaining.set(id,left-1);}
  }
  cancel(peer: string, request?: string) {
    for (const pending of new Set(this.pending.values())) {
      for (const waiter of pending.waiters) {
        const [owner, id] = JSON.parse(waiter);
        if (owner === peer && (!request || request === id)) pending.waiters.delete(waiter);
      }
      if (!pending.waiters.size) {
        this.peers.get(pending.owner)?.send({type: 'abort', token: pending.token});
        for (const [key, value] of this.pending) if (value === pending) this.pending.delete(key);
      }
    }
    this.reassign(peer,true);
    for(const id of this.contexts.keys()){const [owner,key]=JSON.parse(id);if(owner===peer && (!request || request===key)){this.contexts.delete(id);this.remaining.delete(id);}}
  }
  disconnect(peer: string) {
    this.cancel(peer);
    this.reassign(peer);
    this.peers.delete(peer);
    for(const key of this.contexts.keys())if(JSON.parse(key)[0]===peer)this.contexts.delete(key);
  }
  private reassign(peer:string, orphaned=false) {
    const reassigned = new Map<string, {key:string;descriptor:unknown;token:string}[]>();
    for (const pending of new Set(this.pending.values())) if (pending.owner === peer && (!orphaned || this.contexts.has(JSON.stringify([peer,pending.ownerRequest])) && !pending.waiters.has(JSON.stringify([peer,pending.ownerRequest,pending.job.key])))) {
      this.peers.get(peer)?.send({type:'abort',token:pending.token});
      const candidate=[...pending.waiters].map(w=>JSON.parse(w) as string[]).find(w=>this.peers.has(w[0]!) && (w[0]!==peer || orphaned && w[1]!==pending.ownerRequest));
      const next=candidate?.[0];
      if(next) { pending.owner=next;pending.ownerRequest=candidate![1]!;pending.token=crypto.randomUUID();pending.started=this.now();const waiter=candidate!;const group=JSON.stringify([next,waiter[1]]);const jobs=reassigned.get(group)??[];jobs.push({...pending.job,token:pending.token});reassigned.set(group,jobs); }
      else this.finish(peer,pending.token,{error:'REQUEST_FAILED'},false);
    }
    for(const [group,jobs] of reassigned){const [owner,request]=JSON.parse(group);this.peers.get(owner)!.send({type:'execute',jobs,request,metadata:this.contexts.get(group)});}
  }
}
