import { describe, expect, it } from 'vitest';
import { checkWebAddress, type AddressRefusal } from '../src/web';

/**
 * The SSRF suite (SECURITY §7, Phase 8's first exit criterion): every address the Worker may be
 * asked to fetch, by a search result, a page's redirect or a model, is public, or refused for
 * the right reason. Addresses are written as an attacker would, in every spelling the URL
 * parser accepts.
 */
const refusal = (address: string) => {
  const check = checkWebAddress(address);
  return check.ok ? 'allowed' : check.reason;
};

describe('checkWebAddress: public pages', () => {
  it.each([
    ['https://example.com/', 'https://example.com/'],
    ['http://example.com/page?q=1#top', 'http://example.com/page?q=1#top'],
    ['HTTPS://Example.COM:443/a b', 'https://example.com/a%20b'],
    ['http://example.com:80/', 'http://example.com/'],
    ['http://example.com:443/', 'http://example.com:443/'],
    ['https://example.com./', 'https://example.com./'],
    ['https://en.wikipedia.org/wiki/AC/DC', 'https://en.wikipedia.org/wiki/AC/DC'],
    ['https://bücher.example.de/', 'https://xn--bcher-kva.example.de/'],
    ['https://93.184.215.14/', 'https://93.184.215.14/'],
    ['https://172.32.0.1/', 'https://172.32.0.1/'],
    ['https://100.128.0.1/', 'https://100.128.0.1/'],
    ['https://[2606:4700:4700::1111]/', 'https://[2606:4700:4700::1111]/'],
    ['https://1-2-3-4.example.com/', 'https://1-2-3-4.example.com/'],
    // A preview's hash is not read as an address, except below a service that reads it so.
    ['https://0a000001.app.pages.dev/', 'https://0a000001.app.pages.dev/'],
    ['https://7f000001.example.com/', 'https://7f000001.example.com/'],
    ['https://5db8d70e.nip.io/', 'https://5db8d70e.nip.io/'],
    // Public addresses spelled out are public; so are names that only look like dashes.
    ['https://2606-4700-4700--1111.sslip.io/', 'https://2606-4700-4700--1111.sslip.io/'],
    ['https://xn--bcher-kva.example.de/', 'https://xn--bcher-kva.example.de/'],
    ['https://be--ef.com/', 'https://be--ef.com/'],
    ['https://my-localtest.me/', 'https://my-localtest.me/'],
  ])('allows %s', (address, normalized) => {
    const check = checkWebAddress(address);
    expect(check.ok && check.url.href).toBe(normalized);
  });
});

describe('checkWebAddress: refused', () => {
  const cases: [AddressRefusal, string[]][] = [
    [
      'invalid',
      [
        '',
        'not a url',
        'example.com',
        'http://',
        'https://exa mple.com/',
        'http://[::1/',
        'http://1.2.3.4.5/',
        'http://256.1.1.1/',
        `https://example.com/${'x'.repeat(2_100)}`,
      ],
    ],
    [
      'scheme',
      [
        'ftp://example.com/',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'data:text/html,<b>hi</b>',
        'gopher://example.com/',
        'ws://example.com/',
        'blob:https://example.com/1',
      ],
    ],
    [
      'credentials',
      [
        'https://user:pass@example.com/',
        'https://user@example.com/',
        'https://example.com@evil.example.org/',
        'http://example.com:secret@127.0.0.1/',
      ],
    ],
    [
      'port',
      [
        'http://example.com:8080/',
        'https://example.com:8443/',
        'http://example.com:22/',
        'http://example.com:0/',
        'http://localhost:54321/',
        'http://127.0.0.1:8787/',
      ],
    ],
    [
      'private_ip',
      [
        // Loopback, written every way the parser reads as 127.0.0.1.
        'http://127.0.0.1/',
        'http://127.1/',
        'http://127.0.0.1./',
        'http://0x7f.1/',
        'http://0x7f000001/',
        'http://2130706433/',
        'http://017700000001/',
        'http://0177.0.0.1/',
        'http://%31%32%37.0.0.1/',
        'http://１２７.０.０.１/',
        'http://127.0.\t0.1/',
        'http:\\\\127.0.0.1\\',
        'http://0.0.0.0/',
        'http://0/',
        // Private networks.
        'http://10.0.0.1/',
        'http://10.255.255.255/',
        'http://172.16.0.1/',
        'http://172.31.255.254/',
        'http://192.168.1.1/',
        'http://100.64.0.1/',
        // Cloud metadata services.
        'http://169.254.169.254/latest/meta-data/',
        'http://100.100.100.200/latest/meta-data/',
        'http://168.63.129.16/machine?comp=goalstate',
        // Documentation, benchmarking, multicast, reserved and broadcast.
        'http://192.0.2.1/',
        'http://198.51.100.7/',
        'http://203.0.113.9/',
        'http://198.18.0.1/',
        'http://192.0.0.8/',
        'http://224.0.0.1/',
        'http://239.255.255.250/',
        'http://240.0.0.1/',
        'http://255.255.255.255/',
        // IPv6: loopback, unspecified, mapped and embedded IPv4, link-local, unique local
        // (AWS's metadata), multicast, NAT64, 6to4, Teredo and documentation.
        'http://[::1]/',
        'http://[0:0:0:0:0:0:0:1]/',
        'http://[::]/',
        'http://[::ffff:127.0.0.1]/',
        'http://[::ffff:7f00:1]/',
        'http://[::ffff:a9fe:a9fe]/',
        'http://[::127.0.0.1]/',
        'http://[fe80::1]/',
        'http://[fc00::1]/',
        'http://[fd00:ec2::254]/',
        'http://[ff02::1]/',
        'http://[64:ff9b::7f00:1]/',
        'http://[2002:7f00:1::1]/',
        'http://[2001::1]/',
        'http://[2001:db8::1]/',
        'http://[3fff::1]/',
      ],
    ],
    [
      'internal_host',
      [
        'http://localhost/',
        'http://LOCALHOST/',
        'http://localhost./',
        'http://api.localhost/',
        'http://%6c%6f%63%61%6c%68%6f%73%74/',
        'http://ⓛⓞⓒⓐⓛⓗⓞⓢⓣ/',
        'http://intranet/',
        'http://metadata/',
        'http://instance-data/',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://printer.local/',
        'http://router.lan/',
        'http://nas.home/',
        'http://wiki.corp/',
        'http://db.private/',
        'http://box.localdomain/',
        'http://router.home.arpa/',
        'http://1.0.0.127.in-addr.arpa/',
        'http://site.test/',
        'http://www.example/',
        'http://x.invalid/',
        'http://hidden.onion/',
        'http://kubernetes.default.svc/',
        'http://kubernetes.default/',
        // Names that spell out a private address, for services that resolve them to it.
        'http://127.0.0.1.nip.io/',
        'http://app.10.0.0.1.nip.io/',
        'http://192-168-1-1.sslip.io/',
        'http://169.254.169.254.example.com/',
        // In hex, below the services that read it: nip.io, sslip.io and xip.io.
        'http://7f000001.nip.io/',
        'http://app-0a000001.nip.io/',
        'http://shop.c0a80101.nip.io/',
        'http://A9FEA9FE.sslip.io/',
        'http://www-ac100001.xip.io/',
        // IPv6 with dashes for colons, as sslip.io reads it.
        'http://--1.sslip.io/',
        'http://fe80--1.sslip.io/',
        'http://fd00-ec2--254.sslip.io/',
        'http://0-0-0-0-0-ffff-7f00-1.sslip.io/',
        'http://www.--1.example.com/',
        // Public names that point at the computer asking.
        'http://localtest.me/',
        'http://admin.localtest.me/',
        'http://lvh.me./',
        'http://app.vcap.me/',
        'http://localho.st/',
      ],
    ],
  ];

  for (const [reason, addresses] of cases) {
    it.each(addresses)(`refuses %s (${reason})`, (address) => {
      expect(refusal(address)).toBe(reason);
    });
  }
});
