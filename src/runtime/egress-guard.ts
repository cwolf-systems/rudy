// Nothing leaves the machine unless a command asks for it by name.
//
// lockNetwork() replaces the ways a Node process reaches the network (fetch, http and https
// requests, raw TCP/TLS/UDP sockets, DNS lookups) with functions that throw. The CLI calls it
// before any command runs, so a bug or a dependency cannot send anything by accident. An
// architecture test keeps every other module from importing network APIs at all.
//
// This is defence in depth, not a sandbox: native code can still reach the network. For a
// guarantee the kernel enforces, run under an OS sandbox (see DESIGN.md, "Local security").

import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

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

export function lockNetwork(): void {
  if (locked) return;
  locked = true;
  const block = (what: string) => (): never => { throw new EgressBlockedError(what); };
  globalThis.fetch = block('fetch') as typeof fetch;
  http.request = block('http.request') as typeof http.request;
  http.get = block('http.get') as typeof http.get;
  https.request = block('https.request') as typeof https.request;
  https.get = block('https.get') as typeof https.get;
  net.connect = block('net.connect') as typeof net.connect;
  net.createConnection = block('net.createConnection') as typeof net.createConnection;
  net.Socket.prototype.connect = block('socket.connect') as typeof net.Socket.prototype.connect;
  tls.connect = block('tls.connect') as typeof tls.connect;
  dgram.createSocket = block('dgram.createSocket') as typeof dgram.createSocket;
  dns.lookup = block('dns.lookup') as unknown as typeof dns.lookup;
  dns.promises.lookup = block('dns.promises.lookup') as typeof dns.promises.lookup;
  dns.resolve = block('dns.resolve') as unknown as typeof dns.resolve;
}
