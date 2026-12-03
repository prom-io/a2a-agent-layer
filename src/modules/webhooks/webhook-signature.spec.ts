import { createHmac } from 'crypto';
import {
  buildSignatureHeader,
  computeSignature,
  generateWebhookSecret,
  parseSignatureHeader,
  SECRET_PATTERN,
  verifySignatureHeader,
} from './webhook-signature';

const secret = 'a'.repeat(64);
const body = '{"id":"del-1","event":"usage.recorded","data":{"tokensUsed":12}}';
const now = new Date('2026-12-03T12:00:00.000Z');
const nowSeconds = Math.floor(now.getTime() / 1000);

describe('webhook signatures', () => {
  it('signs "<timestamp>.<body>" with HMAC-SHA256', () => {
    const header = buildSignatureHeader(secret, body, now);
    const expected = createHmac('sha256', secret).update(`${nowSeconds}.${body}`).digest('hex');

    expect(header).toBe(`t=${nowSeconds},v1=${expected}`);
  });

  it('verifies its own signature', () => {
    const header = buildSignatureHeader(secret, body, now);

    expect(verifySignatureHeader({ secret, header, body, now })).toEqual({
      valid: true,
      timestamp: nowSeconds,
    });
  });

  it('rejects a tampered body', () => {
    const header = buildSignatureHeader(secret, body, now);

    expect(
      verifySignatureHeader({ secret, header, body: body.replace('12', '13'), now }).reason,
    ).toBe('signature_mismatch');
  });

  it('rejects a moved timestamp, since it is part of the signed payload', () => {
    const header = buildSignatureHeader(secret, body, now).replace(`t=${nowSeconds}`, `t=${nowSeconds + 1}`);

    expect(verifySignatureHeader({ secret, header, body, now }).reason).toBe('signature_mismatch');
  });

  it('rejects the wrong secret', () => {
    const header = buildSignatureHeader(secret, body, now);

    expect(verifySignatureHeader({ secret: 'b'.repeat(64), header, body, now }).valid).toBe(false);
  });

  it('bounds replays with the tolerance, in both directions', () => {
    const header = buildSignatureHeader(secret, body, now);
    const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);

    expect(verifySignatureHeader({ secret, header, body, now: later(300) }).valid).toBe(true);
    expect(verifySignatureHeader({ secret, header, body, now: later(301) }).reason).toBe(
      'timestamp_out_of_tolerance',
    );
    expect(verifySignatureHeader({ secret, header, body, now: later(-301) }).reason).toBe(
      'timestamp_out_of_tolerance',
    );
    expect(
      verifySignatureHeader({ secret, header, body, now: later(600), toleranceSeconds: 900 }).valid,
    ).toBe(true);
  });

  it('accepts either secret during a rotation', () => {
    const rotated = 'c'.repeat(64);
    const header = buildSignatureHeader(rotated, body, now);

    expect(verifySignatureHeader({ secret: [secret, rotated], header, body, now }).valid).toBe(true);
  });

  it('accepts several v1 values and ignores unknown versions', () => {
    const good = computeSignature(secret, nowSeconds, body);
    const header = `t=${nowSeconds},v1=${'0'.repeat(64)},v2=whatever,v1=${good}`;

    expect(verifySignatureHeader({ secret, header, body, now }).valid).toBe(true);
  });

  it.each([
    undefined,
    '',
    'v1=abc',
    `t=${nowSeconds}`,
    `t=soon,v1=${'0'.repeat(64)}`,
    `t=${nowSeconds},v1=XYZ`,
    `t=${nowSeconds};v1=${'0'.repeat(64)}`,
  ])('treats %p as malformed', (header) => {
    expect(parseSignatureHeader(header)).toBeNull();
    expect(verifySignatureHeader({ secret, header, body, now }).reason).toBe('malformed_header');
  });

  it('generates 32-byte hex secrets that differ every time', () => {
    const first = generateWebhookSecret();
    expect(first).toMatch(SECRET_PATTERN);
    expect(generateWebhookSecret()).not.toBe(first);
  });
});
