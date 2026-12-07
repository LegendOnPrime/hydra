import { describe, expect, it } from 'vitest';
import { parseClientMessage } from '../apps/server/src/hub.js';
import { isAllowedOrigin } from '../apps/server/src/origin.js';

/**
 * Cross-site WebSocket hijacking: browsers do not apply the same-origin policy
 * to WebSockets, so a loopback check alone lets any open page read the stream.
 */
describe('isAllowedOrigin', () => {
  it('allows the local UI on any port', () => {
    expect(isAllowedOrigin({ origin: 'http://127.0.0.1:5273' })).toBe(true);
    expect(isAllowedOrigin({ origin: 'http://localhost:5273' })).toBe(true);
    expect(isAllowedOrigin({ origin: 'http://[::1]:5273' })).toBe(true);
  });

  it('allows non-browser clients, which send no Origin at all', () => {
    expect(isAllowedOrigin({})).toBe(true);
    expect(isAllowedOrigin({ origin: undefined })).toBe(true);
  });

  it('refuses any remote page', () => {
    expect(isAllowedOrigin({ origin: 'https://evil.example' })).toBe(false);
    expect(isAllowedOrigin({ origin: 'http://127.0.0.1.evil.example' })).toBe(false);
    expect(isAllowedOrigin({ origin: 'http://localhost.evil.example' })).toBe(false);
    expect(isAllowedOrigin({ origin: 'http://169.254.169.254' })).toBe(false);
    expect(isAllowedOrigin({ origin: 'not a url' })).toBe(false);
  });
});

/**
 * The browser is untrusted input. These tests pin the boundary: no client
 * message may carry anything that could become a shell command, and anything
 * that does not match a known shape exactly must be rejected rather than
 * coerced into something usable.
 */
describe('parseClientMessage', () => {
  it('accepts the known message shapes', () => {
    expect(parseClientMessage('{"t":"subscribe"}')).toEqual({ t: 'subscribe' });
    expect(parseClientMessage('{"t":"setMode","mode":"MOCK"}')).toEqual({
      t: 'setMode',
      mode: 'MOCK',
    });
    expect(parseClientMessage('{"t":"requestOutput","agentId":"a@b"}')).toEqual({
      t: 'requestOutput',
      agentId: 'a@b',
    });
  });

  it('rejects malformed and unknown input', () => {
    expect(parseClientMessage('not json')).toBeNull();
    expect(parseClientMessage('null')).toBeNull();
    expect(parseClientMessage('[]')).toBeNull();
    expect(parseClientMessage('{"t":"exec","command":"rm -rf /"}')).toBeNull();
    expect(parseClientMessage('{"t":"setMode","mode":"PROD"}')).toBeNull();
    expect(parseClientMessage('{"t":"requestOutput","agentId":""}')).toBeNull();
  });

  it('accepts a well-formed spawn request', () => {
    const parsed = parseClientMessage(
      JSON.stringify({
        t: 'spawn',
        request: {
          agentType: 'coder',
          name: 'worker-1',
          task: 'do the thing',
          parentId: null,
          model: null,
        },
      }),
    );
    expect(parsed).toEqual({
      t: 'spawn',
      request: {
        agentType: 'coder',
        name: 'worker-1',
        task: 'do the thing',
        parentId: null,
        model: null,
      },
    });
  });

  it.each([
    ['shell metacharacters in agentType', { agentType: 'coder; rm -rf /' }],
    ['command substitution in name', { name: '$(whoami)' }],
    ['backticks in name', { name: '`id`' }],
    ['pipe in model', { model: 'opus|sh' }],
    ['newline injection in name', { name: 'ok\nmalicious' }],
    ['path traversal in agentType', { agentType: '../../etc/passwd' }],
    ['empty task', { task: '' }],
  ])('rejects spawn with %s', (_label, override) => {
    const request = {
      agentType: 'coder',
      name: 'worker',
      task: 'do the thing',
      parentId: null,
      model: null,
      ...override,
    };
    expect(parseClientMessage(JSON.stringify({ t: 'spawn', request }))).toBeNull();
  });

  it('rejects an oversized task rather than truncating it', () => {
    const request = {
      agentType: 'coder',
      name: 'worker',
      task: 'x'.repeat(4001),
      parentId: null,
      model: null,
    };
    expect(parseClientMessage(JSON.stringify({ t: 'spawn', request }))).toBeNull();
  });
});
