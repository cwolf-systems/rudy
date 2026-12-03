// Nothing leaves the machine unless a command asks for it by name.
//
// lockNetwork() replaces, for the rest of the process, every way a Node program reaches the
// network or starts code the lock would not cover, with functions that throw EgressBlockedError:
//
//   fetch, WebSocket, EventSource           (the global web APIs)
//   http, https: request, get; http2.connect
//   net: connect, createConnection, Socket.prototype.connect (TCP and TLS sockets, and every
//        client built on them); tls.connect
//   dgram: createSocket, Socket.prototype.send and connect (UDP)
//   dns: every lookup*, resolve* and reverse function, on the module, on dns/promises, and on
//        both Resolver classes (including resolvers created before the lock)
//   child_process: every function, and ChildProcess.prototype.spawn; cluster.fork
//   worker_threads.Worker (a worker would load fresh, unlocked modules)
//   process.dlopen (loading a native addon) and process.binding (raw internal bindings)
//
// Named ES imports of these (`import { request } from 'node:http'`) see the replacements too.
// The CLI calls it before any command runs, and an architecture test keeps every other module
// from importing these APIs at all.
//
// What it cannot cover: native code already loaded before the lock, and a reference to one of
// these functions captured before the lock. It is defence in depth, not a sandbox; for a
// guarantee the kernel enforces, run under an OS sandbox (DESIGN.md, "Local security").

import childProcess from 'node:child_process';
import cluster from 'node:cluster';
import dgram from 'node:dgram';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';
import workerThreads from 'node:worker_threads';

export class EgressBlockedError extends Error {
  constructor(what: string) {
    super(`rudy: network access blocked (${what}); this command runs offline`);
    this.name = 'EgressBlockedError';
  }
}

let locked = false;

export function isNetworkLocked(): boolean {
  return locked;
}

type Patchable = Record<string, unknown>;

const blocker = (what: string) => function blocked(): never { throw new EgressBlockedError(what); };

function block(target: object, name: string, label: string): void {
  Object.defineProperty(target, name, { value: blocker(label), writable: true, configurable: true, enumerable: true });
}

/** Every function-valued property name on an object and its prototypes, below Object.prototype. */
function functionNames(target: object): string[] {
  const names = new Set<string>();
  for (let o: object | null = target; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o) as object | null) {
    for (const name of Object.getOwnPropertyNames(o)) {
      if (name === 'constructor') continue;
      const d = Object.getOwnPropertyDescriptor(o, name);
      if (d && typeof d.value === 'function') names.add(name);
    }
  }
  return [...names];
}

const DNS_QUERY = /^(lookup|resolve|reverse)/;

export function lockNetwork(): void {
  if (locked) return;
  locked = true;
  const g = globalThis as unknown as Patchable;
  block(g, 'fetch', 'fetch');
  block(g, 'WebSocket', 'WebSocket');
  block(g, 'EventSource', 'EventSource');

  block(http, 'request', 'http.request');
  block(http, 'get', 'http.get');
  block(https, 'request', 'https.request');
  block(https, 'get', 'https.get');
  block(http2, 'connect', 'http2.connect');

  block(net, 'connect', 'net.connect');
  block(net, 'createConnection', 'net.createConnection');
  block(net.Socket.prototype, 'connect', 'socket.connect');
  block(tls, 'connect', 'tls.connect');

  block(dgram, 'createSocket', 'dgram.createSocket');
  block(dgram.Socket.prototype, 'send', 'dgram send');
  block(dgram.Socket.prototype, 'connect', 'dgram connect');

  for (const target of [dns, dns.promises, dnsPromises, dns.Resolver.prototype, dns.promises.Resolver.prototype, dnsPromises.Resolver.prototype]) {
    for (const name of functionNames(target)) if (DNS_QUERY.test(name)) block(target, name, `dns ${name}`);
  }

  for (const name of Object.keys(childProcess)) {
    if (name !== 'ChildProcess' && typeof (childProcess as unknown as Patchable)[name] === 'function') block(childProcess, name, `child_process.${name}`);
  }
  block(childProcess.ChildProcess.prototype, 'spawn', 'child_process spawn');
  block(cluster, 'fork', 'cluster.fork');
  block(workerThreads, 'Worker', 'worker_threads.Worker');

  block(process, 'dlopen', 'process.dlopen');
  block(process, 'binding', 'process.binding');

  syncBuiltinESMExports(); // named ES imports of these modules see the replacements
}
