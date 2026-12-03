import { describe, expect, it } from 'vitest';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { EgressBlockedError, isNetworkLocked, lockNetwork } from '../../src/lib/egress-guard.js';

describe('lockNetwork', () => {
  it('makes every way out of the process throw', async () => {
    lockNetwork();
    expect(isNetworkLocked()).toBe(true);
    await expect(async () => fetch('https://example.com')).rejects.toBeInstanceOf(EgressBlockedError);
    expect(() => http.request('http://example.com')).toThrow(EgressBlockedError);
    expect(() => https.get('https://example.com')).toThrow(EgressBlockedError);
    expect(() => net.connect(443, 'example.com')).toThrow(EgressBlockedError);
    expect(() => new net.Socket().connect(443, 'example.com')).toThrow(EgressBlockedError);
    expect(() => dns.lookup('example.com', () => {})).toThrow(EgressBlockedError);
    await expect(async () => dns.promises.lookup('example.com')).rejects.toBeInstanceOf(EgressBlockedError);
  });
});
