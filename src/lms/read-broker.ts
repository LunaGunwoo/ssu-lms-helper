// Only normalized academic data crosses this boundary. Authentication stays in Canvas.
export type ReadPolicy = {kind: 'ttl'} | {kind: 'manual' | 'unlock'; demand: string};
export type ReadJob = {key: string; descriptor: unknown};
export type ReadOutcome = {value?: unknown; error?: string; status?: number; validated?:boolean; checkedAt?:number};
type Entry = {value: unknown; started: number; used: number; bytes: number; demand?:string};
type Pending = {token: string; started: number; owner: string; waiters: Set<string>; generation: number; demand:string; job:ReadJob};
export type BrokerPeer = {send(message: unknown): void; account: string};
export class ReadBroker {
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
  read(peer: string, request: string, jobs: ReadJob[], policy: ReadPolicy) {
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
        cached.used = this.now(); this.deliver(waiter, {value: cached.value,checkedAt:cached.started}); continue;
      }
      const flightKey = JSON.stringify([key, generation]);
      const flight = this.pending.get(flightKey) ?? (policy.kind === 'ttl' ? active : undefined);
      if (flight) { flight.waiters.add(waiter); continue; }
      const next = (this.generations.get(key) ?? 0) + 1;
      this.generations.set(key, next);
      const pending = {token: crypto.randomUUID(), started: this.now(), owner: peer, waiters: new Set([waiter]), generation: next, demand,job};
      this.pending.set(flightKey, pending); this.pending.set(key, pending);
      execute.push({...job, token: pending.token});
    }
    if (execute.length) this.peers.get(peer)?.send({type: 'execute', jobs: execute});
  }
  finish(peer: string, token: string, outcome: ReadOutcome, cacheable: boolean) {
    const found = [...this.pending].find(([, value]) => value.token === token && value.owner === peer);
    if (!found) return;
    const pending = found[1];
    const aliases = [...this.pending].filter(([, value]) => value === pending).map(([key]) => key);
    const key = aliases.find(key => this.generations.has(key));
    if (key && cacheable && !outcome.error && this.generations.get(key) === pending.generation) this.commit(key,pending,outcome);
    for (const alias of aliases) this.pending.delete(alias);
    for (const waiter of pending.waiters) this.deliver(waiter, {...outcome,checkedAt:pending.started, validated:JSON.parse(waiter)[0] === peer});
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
  }
  disconnect(peer: string) {
    this.cancel(peer);
    const reassigned = new Map<string, {key:string;descriptor:unknown;token:string}[]>();
    for (const pending of new Set(this.pending.values())) if (pending.owner === peer) {
      const next=[...pending.waiters].map(w=>JSON.parse(w)[0] as string).find(id=>id!==peer && this.peers.has(id));
      if(next) { pending.owner=next;pending.token=crypto.randomUUID();pending.started=this.now();const jobs=reassigned.get(next)??[];jobs.push({...pending.job,token:pending.token});reassigned.set(next,jobs); }
      else this.finish(peer,pending.token,{error:'REQUEST_FAILED'},false);
    }
    this.peers.delete(peer);
    for(const [owner,jobs] of reassigned)this.peers.get(owner)!.send({type:'execute',jobs});
  }
}
