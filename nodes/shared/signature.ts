import { createHmac, timingSafeEqual } from 'crypto';

export const SIGNATURE_HEADER = 'x-deployseal-signature';

/** The value DeploySeal sends in X-DeploySeal-Signature: sha256= and the lowercase hex HMAC-SHA256 of the raw body. */
export function signBody(rawBody: Buffer | string, secret: string): string {
	return 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Checks a delivery the way docs/webhooks describes: HMAC-SHA256 over the raw
 * request body with the endpoint's signing secret as the UTF-8 key, compared in
 * constant time. A missing header or one of the wrong length is a mismatch.
 */
export function verifySignature(
	rawBody: Buffer | string | undefined,
	header: string | string[] | undefined,
	secret: string,
): boolean {
	if (rawBody === undefined || header === undefined) return false;
	const received = Array.isArray(header) ? header[0] : header;
	if (typeof received !== 'string' || received === '') return false;
	const expected = Buffer.from(signBody(rawBody, secret), 'utf8');
	const actual = Buffer.from(received.trim(), 'utf8');
	if (expected.length !== actual.length) return false;
	return timingSafeEqual(expected, actual);
}
