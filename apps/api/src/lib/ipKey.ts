import { ipKeyGenerator } from 'express-rate-limit';

/**
 * The identity a rate limit counts. One home or phone gets a whole IPv6 network (/56 to /64), so counting single
 * IPv6 addresses would let anyone dodge every limit by changing address. IPv4 is used as is.
 */
export function ipKey(ip: string | undefined): string {
  return ip ? ipKeyGenerator(ip) : 'unknown';
}
