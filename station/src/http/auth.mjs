import { timingSafeEqual } from 'node:crypto';

export function makeAuth(token) {
  const expected = Buffer.from(token);
  return (u) => {
    const given = Buffer.from(u.searchParams.get('token') ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
}

export const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
