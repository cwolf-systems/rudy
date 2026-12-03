// The egress guard, checked against what actually arrives: a TCP listener and a UDP listener
// (also used as the DNS server of resolvers made before the lock) are started first, a route is
// shown to reach them while unlocked, and after lockNetwork() every route must throw
// EgressBlockedError and neither listener may see a single connection or packet.
//
// The routes are listed here, independently of the guard, and the DNS and child_process ones are
// enumerated from Node's own modules, so a function Node adds is tested without anyone listing it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import childProcess from 'node:child_process';
import cluster from 'node:cluster';
import dgram from 'node:dgram';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http, { request as namedRequest } from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Worker } from 'node:worker_threads';
import { EgressBlockedError, isNetworkLocked, lockNetwork } from '../../src/runtime/index.ts';

let tcp: net.Server;
let udp: dgram.Socket;
let tcpPort = 0, udpPort = 0;
let connections = 0, packets = 0;
let resolver: dns.Resolver;
let promisesResolver: dnsPromises.Resolver;

beforeAll(async () => {
  tcp = net.createServer((s) => { connections++; s.destroy(); });
  await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
  tcpPort = (tcp.address() as net.AddressInfo).port;
  udp = dgram.createSocket('udp4');
  udp.on('message', () => { packets++; });
  await new Promise<void>((r) => udp.bind(0, '127.0.0.1', r));
  udpPort = udp.address().port;
  resolver = new dns.Resolver({ timeout: 200, tries: 1 });
  resolver.setServers([`127.0.0.1:${udpPort}`]);
  promisesResolver = new dnsPromises.Resolver({ timeout: 200, tries: 1 });
  promisesResolver.setServers([`127.0.0.1:${udpPort}`]);

  // the listeners hear an unlocked process: a test that sees nothing later means something
  await new Promise<void>((r) => net.connect(tcpPort, '127.0.0.1').on('connect', function (this: net.Socket) { this.end(); r(); }));
  const probe = dgram.createSocket('udp4');
  await new Promise<void>((r) => probe.send('probe', udpPort, '127.0.0.1', () => { probe.close(); r(); }));
  await until(() => connections === 1 && packets === 1);
  connections = 0;
  packets = 0;
});

afterAll(() => { tcp.close(); udp.close(); });

async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
}

/** Whether a call was refused by the guard, synchronously or as a rejected promise. */
async function refused(call: () => unknown): Promise<boolean> {
  try {
    const out = call();
    if (out instanceof Promise) await out;
    return false;
  } catch (e) {
    return e instanceof EgressBlockedError;
  }
}

const DNS_QUERY = /^(lookup|resolve|reverse)/;
const fnNames = (o: object): string[] => {
  const names = new Set<string>();
  for (let p: object | null = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p) as object | null) {
    for (const n of Object.getOwnPropertyNames(p)) if (n !== 'constructor' && typeof Object.getOwnPropertyDescriptor(p, n)?.value === 'function') names.add(n);
  }
  return [...names];
};

describe('lockNetwork', () => {
  it('stops every route out of the process, and nothing reaches a listener', async () => {
    lockNetwork();
    expect(isNetworkLocked()).toBe(true);
    const at = `127.0.0.1:${tcpPort}`;
    const noop = (): void => {};
    const routes: [string, () => unknown][] = [
      ['fetch', () => fetch(`http://${at}/`)],
      ['WebSocket', () => new WebSocket(`ws://${at}/`)],
      ['http.request', () => http.request(`http://${at}/`).end()],
      ['http.get', () => http.get(`http://${at}/`)],
      ['http.request as a named import', () => namedRequest(`http://${at}/`).end()],
      ['https.request', () => https.request(`https://${at}/`).end()],
      ['https.get', () => https.get(`https://${at}/`)],
      ['http2.connect', () => http2.connect(`http://${at}`)],
      ['net.connect', () => net.connect(tcpPort, '127.0.0.1')],
      ['net.createConnection', () => net.createConnection(tcpPort, '127.0.0.1')],
      ['new net.Socket().connect', () => new net.Socket().connect(tcpPort, '127.0.0.1')],
      ['tls.connect', () => tls.connect(tcpPort, '127.0.0.1')],
      ['dgram.createSocket', () => dgram.createSocket('udp4').send('x', udpPort, '127.0.0.1')],
      ['new dgram.Socket().send', () => new (dgram.Socket as unknown as new (t: string) => dgram.Socket)('udp4').send('x', udpPort, '127.0.0.1')],
      ['new dgram.Socket().connect', () => new (dgram.Socket as unknown as new (t: string) => dgram.Socket)('udp4').connect(udpPort, '127.0.0.1')],
      ['a resolver made before the lock', () => resolver.resolve4('example.test', noop)],
      ['a promises resolver made before the lock', () => promisesResolver.resolveTxt('example.test')],
      ['cluster.fork', () => cluster.fork()],
      ['new Worker', () => new Worker('process.exit(0)', { eval: true })],
      ['new ChildProcess().spawn', () => (new childProcess.ChildProcess() as unknown as { spawn(o: object): unknown }).spawn({ file: process.execPath, args: [process.execPath, '-e', ''] })],
      ['process.dlopen', () => { process.dlopen({ exports: {} } as NodeJS.Module, '/nonexistent.node'); }],
      ['process.binding', () => (process as unknown as { binding(n: string): unknown }).binding('tcp_wrap')],
    ];
    for (const target of [dns, dns.promises, dnsPromises, new dns.Resolver(), new dnsPromises.Resolver()]) {
      for (const name of fnNames(target).filter((n) => DNS_QUERY.test(n))) {
        const fn = (target as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!;
        routes.push([`dns ${name}`, () => fn.call(target, name.startsWith('lookupService') ? '127.0.0.1' : 'example.test', ...(name.startsWith('lookupService') ? [22] : []), noop)]);
      }
    }
    for (const name of Object.keys(childProcess)) {
      const fn = (childProcess as unknown as Record<string, unknown>)[name];
      if (name === 'ChildProcess' || typeof fn !== 'function') continue;
      routes.push([`child_process.${name}`, () => (fn as (...a: unknown[]) => unknown)(process.execPath, ['-e', ''])]);
    }

    const open: string[] = [];
    for (const [name, call] of routes) if (!(await refused(call))) open.push(name);
    expect(open).toEqual([]);
    expect(routes.length).toBeGreaterThan(40);

    await new Promise((r) => setTimeout(r, 300)); // anything that slipped through has time to arrive
    expect(connections).toBe(0);
    expect(packets).toBe(0);
  });
});
