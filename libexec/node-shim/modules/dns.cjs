'use strict';
// node:dns (+ dns/promises) — the -p bundle captures both in transport modules.
// The round-trip targets a literal IP (127.0.0.1), and txiki's native `fetch`
// does its own resolution, so dns.lookup is not on the request hot path here.
// lookup() is implemented for the cases that CAN arise without a resolver:
// IPv4/IPv6 literals and 'localhost'. Characterized by
// test/shim/node-shim-core.test.cjs (dns row).
//
// DIVERGENCE: OS name lookup and the default resolver remain unimplemented.
// Explicit promises.Resolver instances below use independent DNS channels.
// node's lookup answers an IP literal itself, by node's net.isIP (internal/ip.cjs); '999.1.1.1' is a name.
const { isIP } = require('../internal/ip.cjs');

function resolveLiteral(hostname) {
  if (hostname === 'localhost') return { address: '127.0.0.1', family: 4 };
  const family = isIP(hostname);
  if (family) return { address: hostname, family };
  return null;
}

function lookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  const hit = resolveLiteral(hostname);
  if (!hit) {
    const e = new Error(`node-shim: dns.lookup('${hostname}') not implemented (OS name lookup)`);
    if (cb) return cb(e);
    throw e;
  }
  const all = options && options.all;
  if (cb) return queueMicrotask(() => cb(null, all ? [hit] : hit.address, all ? undefined : hit.family));
}

async function pLookup(hostname, options = {}) {
  const hit = resolveLiteral(hostname);
  if (!hit) throw new Error(`node-shim: dns.promises.lookup('${hostname}') not implemented (OS name lookup)`);
  return options && options.all ? [hit] : { address: hit.address, family: hit.family };
}

function unimplemented(name) {
  return function () { throw new Error(`node-shim: dns.${name} not implemented (default resolver)`); };
}
const RESOLVERS = ['resolve', 'resolve4', 'resolve6', 'resolveMx', 'resolveTxt',
  'resolveSrv', 'resolveNs', 'resolveCname', 'reverse'];

// Each Resolver owns one c-ares channel. All validation which throws in Node
// happens before creating a Promise, including resolve() dispatch.
const { invalidArgType } = require('../internal/node-errors.cjs');
function invalidValue(message) {
  return Object.assign(new TypeError(message), { code: 'ERR_INVALID_ARG_VALUE' });
}

function stringArg(name, value) {
  if (typeof value !== 'string') throw invalidArgType(`The "${name}" argument must be of type string`, value);
  if (value.includes('\0')) {
    throw invalidValue(`The argument '${name}' must be a string without null bytes. Received '${value.replaceAll('\0', '\\x00')}'`);
  }
}

function intOption(name, value, min, max) {
  if (typeof value !== 'number') throw invalidArgType(`The "options.${name}" property must be of type number`, value);
  if (!Number.isInteger(value) || value < min || value > max) {
    const range = Number.isInteger(value) ? `>= ${min} && <= ${max}` : 'an integer';
    throw Object.assign(new RangeError(`The value of "options.${name}" is out of range. It must be ${range}. Received ${value}`),
      { code: 'ERR_OUT_OF_RANGE' });
  }
}

function serverAddress(value, index) {
  if (typeof value !== 'string') throw invalidArgType(`The "servers[${index}]" argument must be of type string`, value);
  const match = !isIP(value) && (/^\[([^\]]+)\](?::(\d+))?$/.exec(value) || /^(.+):(\d+)$/.exec(value));
  const host = match ? match[1] : value;
  const family = isIP(host);
  if (!family) throw Object.assign(new TypeError('Invalid IP address: ' + value), { code: 'ERR_INVALID_IP_ADDRESS' });
  const port = Number(match && match[2]) || 53;
  if (port > 65535) {
    throw Object.assign(new RangeError(`Port should be >= 0 and < 65536. Received type number (${port}).`),
      { code: 'ERR_SOCKET_BAD_PORT' });
  }
  return (family === 6 ? `[${host}]` : host) + ':' + port;
}

class ResolverBase {
  constructor(options) {
    const { timeout = -1, tries = 4, maxTimeout = 0 } = options ?? {};
    intOption('timeout', timeout, -1, 2147483647);
    intOption('tries', tries, 1, 2147483647);
    intOption('maxTimeout', maxTimeout, 0, 4294967295);
    if (!globalThis.__tjs_dns_resolver) {
      throw Object.assign(new Error('dns.Resolver requires txiki-dns-resolver.patch'), { code: 'ERR_CLODE_ENGINE_FLOOR' });
    }
    this._handle = globalThis.__tjs_dns_resolver(timeout, tries, maxTimeout);
  }
  cancel() { this._handle.cancel(); }
  getServers() {
    const csv = this._handle.getServers();
    return csv ? csv.split(',').map(s => s.replace(/:53$/, '').replace(/^\[(.+)\]$/, '$1')) : [];
  }
  setServers(servers) {
    if (!Array.isArray(servers)) throw invalidArgType('The "servers" argument must be an instance of Array', servers);
    const error = this._handle.setServers(servers.map(serverAddress).join(','));
    if (error) {
      const list = servers.length ? `[ '${servers.join("', '")}' ]` : '[]';
      throw Object.assign(new Error(`c-ares failed to set servers: "${error}" [${list}]`), { code: 'ERR_DNS_SET_SERVERS_FAILED' });
    }
  }
  setLocalAddress(ipv4, ipv6) {
    stringArg('ipv4', ipv4);
    if (ipv6 !== undefined) stringArg('ipv6', ipv6);
    const family = isIP(ipv4);
    if (!family || (ipv6 !== undefined && !isIP(ipv6))) throw invalidValue('Invalid IP address.');
    if (isIP(ipv6) === family) throw invalidValue(`Cannot specify two IPv${family} addresses.`);
    this._handle.setLocal(ipv4);
    if (ipv6 !== undefined) this._handle.setLocal(ipv6);
  }
}

// ares_status_t from the pinned c-ares include/ares.h. DNS errors normally
// have no errno. Invalid reverse input is a libuv EINVAL on this platform.
const statuses = [null, 'ENODATA', 'EFORMERR', 'ESERVFAIL', 'ENOTFOUND', 'ENOTIMP', 'EREFUSED', 'EBADQUERY',
  'EBADNAME', 'EBADFAMILY', 'EBADRESP', 'ECONNREFUSED', 'ETIMEOUT', 'EOF', 'EFILE', 'ENOMEM', 'EDESTRUCTION',
  'EBADSTR', 'EBADFLAGS', 'ENONAME', 'EBADHINTS', 'ENOTINITIALIZED', 'ELOADIPHLPAPI', 'EADDRGETNETWORKPARAMS',
  'ECANCELLED'];

function queryError(syscall, hostname, code) {
  const err = Object.assign(new Error(`${syscall} ${code} ${hostname}`), { syscall, hostname, code });
  if (code === 'EINVAL') err.errno = require('../internal/uv-errors.cjs').uvErrorByName(code).errno;
  return err;
}

function formatRecord(r, any, ttl) {
  const { type } = r;
  switch (type) {
    case 'A':
    case 'AAAA':
      if (any) return { address: r.ADDR, ttl: r.ttl, type };
      return ttl ? { address: r.ADDR, ttl: r.ttl } : r.ADDR;
    case 'TXT': return any ? { entries: r.DATA, type } : r.DATA;
    case 'NS':
    case 'PTR':
    case 'CNAME': {
      const value = r.NSDNAME ?? r.DNAME ?? r.CNAME;
      return any ? { value, type } : value;
    }
    case 'MX': return { exchange: r.EXCHANGE, priority: r.PREFERENCE, type };
    case 'SRV': return { name: r.TARGET, port: r.PORT, priority: r.PRIORITY, weight: r.WEIGHT, type };
    case 'CAA': return { critical: r.CRITICAL, type, [r.TAG]: r.VALUE };
    case 'SOA': return { nsname: r.MNAME, hostmaster: r.RNAME, serial: r.SERIAL, refresh: r.REFRESH,
      retry: r.RETRY, expire: r.EXPIRE, minttl: r.MINIMUM, ...(any ? { type } : {}) };
    case 'NAPTR': return { flags: r.FLAGS, service: r.SERVICES, regexp: r.REGEXP, replacement: r.REPLACEMENT,
      order: r.ORDER, preference: r.PREFERENCE, ...(any ? { type } : {}) };
    case 'TLSA': return { certUsage: r.CERT_USAGE, selector: r.SELECTOR, match: r.MATCH, data: r.DATA };
  }
}

// Node groups ANY answers by parser, regardless of wire order. Its TLSA
// parser adds the starting offset twice, leaving holes after earlier groups
// (measured on Node 24.18 and 26.15 with mixed records).
function anyRecords(records) {
  const values = [];
  const first = records.some(r => r.type === 'CNAME') ? 'CNAME' : 'A';
  for (const type of [first, 'AAAA', 'MX', 'NS', 'TXT', 'SRV', 'PTR', 'NAPTR', 'SOA', 'TLSA', 'CAA']) {
    const group = records.filter(r => r.type === type);
    if (type === 'TLSA' && group.length) values.length *= 2;
    for (const r of group) values.push(formatRecord(r, true));
  }
  return values;
}

const methods = { ANY: 'Any', A: '4', AAAA: '6', CAA: 'Caa', CNAME: 'Cname', MX: 'Mx', NS: 'Ns',
  TLSA: 'Tlsa', TXT: 'Txt', SRV: 'Srv', PTR: 'Ptr', NAPTR: 'Naptr', SOA: 'Soa' };
class Resolver extends ResolverBase {}
for (const [type, suffix] of Object.entries({ ...methods, reverse: 'reverse' })) {
  const reverse = type === 'reverse';
  const syscall = reverse ? 'getHostByAddr' : 'query' + (type === 'A' ? 'A' : type === 'AAAA' ? 'Aaaa' : suffix);
  const method = reverse ? 'reverse' : 'resolve' + suffix;
  Resolver.prototype[method] = function query(name, options) {
    stringArg('name', name);
    if (reverse && !isIP(name)) return Promise.reject(queryError(syscall, name, 'EINVAL'));
    const ttl = !!options?.ttl;
    const hostname = /[^\x00-\x7f]/.test(name) ? require('node:url').domainToASCII(name) : name;
    return this._handle.query(hostname, type).then(({ status, records }) => {
      if (status) throw queryError(syscall, name, statuses[status] || 'UNKNOWN_ARES_ERROR');
      const selected = reverse ? 'PTR' : type;
      const values = type === 'ANY' ? anyRecords(records)
        : records.filter(r => r.type === selected).map(r => formatRecord(r, false, ttl));
      if (!values.length) throw queryError(syscall, name, 'ENODATA');
      return type === 'SOA' ? values[0] : values;
    });
  };
}
Resolver.prototype.resolve = function resolve(hostname, rrtype = 'A') {
  if (typeof rrtype !== 'string') throw invalidArgType('The "rrtype" argument must be of type string', rrtype);
  if (!Object.hasOwn(methods, rrtype)) throw invalidValue(`The argument 'rrtype' is invalid. Received '${rrtype}'`);
  return this['resolve' + methods[rrtype]](hostname);
};

const promises = { lookup: pLookup, Resolver };
for (const n of RESOLVERS) promises[n] = unimplemented(n);

const dns = { ADDRCONFIG: globalThis.__tjs_addrconfig, lookup, promises };
for (const n of RESOLVERS) dns[n] = unimplemented(n);
dns.default = dns;
module.exports = dns;
