import { describe, expect, it } from 'vitest';
import { isBlockedIp } from '../../src/utilities/ssrfGuard.js';

// ───── SSRF IP BLOCKLIST ──────────────────────────────

describe('isBlockedIp', () => {
  it.each([
    { label: '0.0.0.0/8 ("this" network)', ip: '0.0.0.0' },
    { label: '0.0.0.0/8 nonzero host', ip: '0.1.2.3' },
    { label: '10.0.0.0/8 RFC1918', ip: '10.0.0.1' },
    { label: '100.64.0.0/10 CGNAT lower bound', ip: '100.64.0.1' },
    { label: '100.64.0.0/10 CGNAT upper bound', ip: '100.127.255.254' },
    { label: '127.0.0.0/8 loopback', ip: '127.0.0.1' },
    { label: '127.0.0.0/8 high loopback', ip: '127.255.255.254' },
    { label: '169.254.0.0/16 cloud metadata', ip: '169.254.169.254' },
    { label: '172.16.0.0/12 lower bound', ip: '172.16.0.1' },
    { label: '172.16.0.0/12 upper bound', ip: '172.31.255.254' },
    { label: '192.0.0.0/24 IETF protocol', ip: '192.0.0.1' },
    { label: '192.0.2.0/24 TEST-NET-1', ip: '192.0.2.1' },
    { label: '192.168.0.0/16 RFC1918', ip: '192.168.1.1' },
    { label: '198.18.0.0/15 benchmarking', ip: '198.18.0.1' },
    { label: '198.19.0.0/15 benchmarking upper', ip: '198.19.255.254' },
    { label: '198.51.100.0/24 TEST-NET-2', ip: '198.51.100.1' },
    { label: '203.0.113.0/24 TEST-NET-3', ip: '203.0.113.1' },
    { label: '224.0.0.0/4 multicast', ip: '224.0.0.1' },
    { label: '240.0.0.0/4 reserved', ip: '240.0.0.1' },
    { label: '255.255.255.255 broadcast', ip: '255.255.255.255' },
  ])('blocks non-public IPv4 address ($label): $ip', ({ ip }) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each([
    { label: '::/128 unspecified', ip: '::' },
    { label: '::1/128 loopback', ip: '::1' },
    { label: '[::1] bracketed loopback', ip: '[::1]' },
    { label: '::ffff:127.0.0.1 IPv4-mapped loopback', ip: '::ffff:127.0.0.1' },
    { label: '::ffff:10.0.0.1 IPv4-mapped private', ip: '::ffff:10.0.0.1' },
    { label: '::ffff:169.254.169.254 IPv4-mapped metadata', ip: '::ffff:169.254.169.254' },
    { label: '::127.0.0.1 IPv4-compatible loopback', ip: '::127.0.0.1' },
    { label: '64:ff9b::7f00:1 NAT64 loopback', ip: '64:ff9b::7f00:1' },
    { label: '64:ff9b::0a00:1 NAT64 private', ip: '64:ff9b::0a00:1' },
    { label: '100::/64 discard-only', ip: '100::1' },
    { label: '2001:db8::/32 documentation', ip: '2001:db8::1' },
    { label: 'fc00::/7 ULA (fc00)', ip: 'fc00::1' },
    { label: 'fc00::/7 ULA (fd00)', ip: 'fd12:3456:789a::1' },
    { label: 'fe80::/10 link-local', ip: 'fe80::1' },
    { label: 'ff00::/8 multicast', ip: 'ff02::1' },
  ])('blocks non-public IPv6 address ($label): $ip', ({ ip }) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '[2606:4700:4700::1111]',
    '::ffff:8.8.8.8',
    '64:ff9b::0808:0808',
  ])('allows public IP address %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });

  it.each([
    { label: 'empty string', ip: '' },
    { label: 'whitespace only', ip: '   ' },
    { label: 'non-IP string', ip: 'not-an-ip' },
    { label: 'hostname', ip: 'localhost' },
    { label: 'out-of-range IPv4', ip: '999.999.999.999' },
    { label: 'IPv6 link-local with zone ID', ip: 'fe80::1%eth0' },
    { label: 'public IPv6 with zone ID', ip: '2606:4700:4700::1111%en0' },
  ])('fails closed for $label', ({ ip }) => {
    expect(isBlockedIp(ip)).toBe(true);
  });
});
