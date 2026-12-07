import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

// Development/validation utility. Never imported by the routing MCP server.
export class NativeRpc {
  constructor(executable = 'codex.exe', args = []) {
    this.pending = new Map(); this.events = []; this.listeners = new Set(); this.nextId = 0; this.buffer = '';
    this.process = spawn(executable, ['app-server', '--stdio', '--strict-config', ...args], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: {...process.env, CODEX_HOME: process.env.CODEX_HOME || path.join(os.homedir(), '.codex')},
    });
    // Deliberately do not persist native stderr; it may contain private configuration.
    this.process.stderr.on('data', () => {});
    this.process.stdout.on('data', chunk => {
      this.buffer += chunk.toString();
      let newline;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        const waiter = this.pending.get(message.id);
        if (waiter && !message.method) {
          clearTimeout(waiter.timer); this.pending.delete(message.id);
          if (message.error) waiter.reject(new Error(`Native RPC ${waiter.method} failed (${message.error.code})`));
          else waiter.resolve(message.result);
        } else if (message.id !== undefined && message.method) {
          // This diagnostic client never grants approval to execute or mutate anything.
          this.process.stdin.write(JSON.stringify({id:message.id,error:{code:-32601,message:'Unsupported diagnostic request'}})+'\n');
        } else {
          this.events.push(message);
          for(const listener of this.listeners) listener(message);
        }
      }
    });
    const fail = () => { for (const p of this.pending.values()) {clearTimeout(p.timer);p.reject(new Error('Native app-server exited'));} this.pending.clear(); };
    this.process.on('error', fail); this.process.on('exit', fail);
  }
  request(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve,reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {this.pending.delete(id);reject(new Error(`Native RPC timeout: ${method}`));},timeoutMs);
      this.pending.set(id,{resolve,reject,timer,method});
      this.process.stdin.write(JSON.stringify({id,method,params})+'\n');
    });
  }
  async initialize() {
    const result = await this.request('initialize',{clientInfo:{name:'task_router_validation',version:'1.0.0'},capabilities:{experimentalApi:true}});
    this.process.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
    return result;
  }
  waitFor(predicate,timeoutMs) {
    const existing=this.events.find(predicate);
    if(existing)return Promise.resolve(existing);
    return new Promise((resolve,reject)=>{
      const listener=event=>{
        if(!predicate(event))return;
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve(event);
      };
      const timer=setTimeout(()=>{this.listeners.delete(listener);reject(new Error('Native event wait timed out'));},timeoutMs);
      this.listeners.add(listener);
    });
  }
  close() {this.process.stdin.end();this.process.kill();}
}
