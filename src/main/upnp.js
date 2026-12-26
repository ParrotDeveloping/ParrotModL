'use strict';
/**
 * UPnP IGD ile modemde port açma.
 *
 * Yerel sunucuya internetten bağlanılabilmesi için modemin dışarıdan gelen
 * bağlantıyı bu bilgisayara yönlendirmesi gerekir. Çoğu ev modemi bunu UPnP
 * ile programdan yapmaya izin verir: ağda SSDP ile modemi buluyoruz, onun
 * WANIPConnection servisine SOAP ile "AddPortMapping" gönderiyoruz.
 *
 * Bağımlılık yok; yalnız dgram (SSDP) ve net.request (HTTP/SOAP).
 */
const dgram = require('dgram');
const net = require('./net');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
];

/** Modemlerin açıklama (XML) adreslerini toplar. */
function discover(timeout = 2500) {
  return new Promise((resolve) => {
    const found = new Set();
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      return resolve([]);
    }
    const done = () => {
      try {
        sock.close();
      } catch {}
      resolve([...found]);
    };
    sock.on('error', done);
    sock.on('message', (msg) => {
      const m = /^location:\s*(\S+)/im.exec(String(msg));
      if (m) found.add(m[1].trim());
    });
    sock.bind(0, () => {
      for (const st of TARGETS) {
        const req = Buffer.from(
          'M-SEARCH * HTTP/1.1\r\n' +
            `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
            'MAN: "ssdp:discover"\r\n' +
            'MX: 2\r\n' +
            `ST: ${st}\r\n\r\n`
        );
        sock.send(req, SSDP_PORT, SSDP_ADDR, () => {});
      }
    });
    setTimeout(done, timeout);
  });
}

/** XML'den ilk eşleşen etiketin içeriği (basit, bağımlılıksız). */
function tag(xml, name) {
  const m = new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i').exec(xml);
  return m ? m[1].trim() : '';
}

/** Açıklama XML'inden WAN bağlantı servisini bulur. */
async function findService(location) {
  const res = await net.request(location, { timeout: 4000, headers: { Accept: 'text/xml' } });
  if (res.status !== 200) throw new Error('Modem açıklaması okunamadı');
  const xml = res.body.toString('utf8');
  const base = tag(xml, 'URLBase') || location;
  const services = xml.match(/<(?:\w+:)?service>[\s\S]*?<\/(?:\w+:)?service>/gi) || [];
  for (const s of services) {
    const type = tag(s, 'serviceType');
    if (!/WAN(IP|PPP)Connection/i.test(type)) continue;
    const ctrl = tag(s, 'controlURL');
    if (!ctrl) continue;
    return { type, control: new URL(ctrl, base).toString(), host: new URL(location).hostname };
  }
  throw new Error('Modemde WAN bağlantı servisi yok');
}

async function soap(svc, action, args = {}) {
  const body =
    '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${svc.type}">` +
    Object.entries(args)
      .map(([k, v]) => `<${k}>${String(v).replace(/[<>&]/g, '')}</${k}>`)
      .join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const res = await net.request(
    svc.control,
    {
      method: 'POST',
      timeout: 6000,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPAction: `"${svc.type}#${action}"`,
        Accept: 'text/xml',
      },
    },
    body
  );
  const text = res.body.toString('utf8');
  if (res.status !== 200) {
    const code = tag(text, 'errorCode');
    const desc = tag(text, 'errorDescription');
    const e = new Error(`Modem isteği reddetti (${action}${code ? ' ' + code : ''}${desc ? ': ' + desc : ''})`);
    e.code = code;
    throw e;
  }
  return text;
}

/** Bu bilgisayarın modeme bakan yerel IP adresi. */
function localIpFor(host) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => resolve(null));
    s.connect(SSDP_PORT, host, () => {
      try {
        resolve(s.address().address);
      } catch {
        resolve(null);
      } finally {
        try {
          s.close();
        } catch {}
      }
    });
  });
}

/** TCP portu açık mı (kısa süreli bağlantı denemesi)? */
function portOpen(host, port, timeout = 600) {
  return new Promise((resolve) => {
    const s = new (require('net').Socket)();
    const end = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeout);
    s.once('connect', () => end(true));
    s.once('timeout', () => end(false));
    s.once('error', () => end(false));
    s.connect(port, host);
  });
}

/**
 * SSDP yanıtları Windows güvenlik duvarına takılabiliyor (özellikle ağ "Ortak"
 * işaretliyse). O zaman modemi doğrudan yokluyoruz: varsayılan ağ geçidinin
 * bilinen UPnP portlarında bilinen açıklama dosyalarını deniyoruz.
 */
const PROBE_PORTS = [5000, 1900, 49152, 2869, 52869, 49000, 5431, 1780, 37215, 80];
const PROBE_PATHS = [
  '/rootDesc.xml', '/igd.xml', '/gatedesc.xml', '/IGD.xml', '/igddesc.xml', '/description.xml',
  '/upnp/IGD.xml', '/igdupnp/igd.xml', '/DeviceDescription.xml', '/devicedesc.xml', '/gateway.xml', '/InternetGatewayDevice.xml',
];
async function probeGateway() {
  const local = await localIpFor('1.1.1.1');
  if (!local) return [];
  const gw = local.split('.').slice(0, 3).concat('1').join('.');
  const out = [];
  for (const port of PROBE_PORTS) {
    if (!(await portOpen(gw, port))) continue;
    for (const p of PROBE_PATHS) {
      try {
        const url = `http://${gw}:${port}${p}`;
        const res = await net.request(url, { timeout: 1500, headers: { Accept: 'text/xml' } });
        if (res.status === 200 && /WAN(IP|PPP)Connection/i.test(res.body.toString('utf8'))) out.push(url);
      } catch {}
    }
  }
  return out;
}

let cached = null;
async function gateway() {
  if (cached) return cached;
  let locations = await discover();
  if (!locations.length) locations = await probeGateway();
  if (!locations.length) throw new Error('UPNP_NONE');
  let lastErr = null;
  for (const loc of locations) {
    try {
      const svc = await findService(loc);
      svc.localIp = await localIpFor(svc.host);
      cached = svc;
      return svc;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('UPNP_NONE');
}

async function externalIp() {
  const svc = await gateway();
  return tag(await soap(svc, 'GetExternalIPAddress'), 'NewExternalIPAddress');
}

/** TCP portunu bu bilgisayara yönlendirir. Bazı modemler süresiz (0) kaydı reddeder. */
async function addMapping(port, description = 'ParrotModL') {
  const svc = await gateway();
  if (!svc.localIp) throw new Error('Yerel IP bulunamadı');
  const args = (lease) => ({
    NewRemoteHost: '',
    NewExternalPort: port,
    NewProtocol: 'TCP',
    NewInternalPort: port,
    NewInternalClient: svc.localIp,
    NewEnabled: 1,
    NewPortMappingDescription: description,
    NewLeaseDuration: lease,
  });
  try {
    await soap(svc, 'AddPortMapping', args(0));
    return { lease: 0, localIp: svc.localIp };
  } catch (e) {
    await soap(svc, 'AddPortMapping', args(7200));
    return { lease: 7200, localIp: svc.localIp };
  }
}

async function removeMapping(port) {
  const svc = await gateway();
  await soap(svc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP' });
}

/** Özel / CGNAT aralığında mı? Öyleyse dışarıdan bu adrese bağlanılamaz. */
function isPrivateIp(ip) {
  const p = String(ip || '').split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) return true;
  return (
    p[0] === 10 ||
    p[0] === 127 ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || // operatör NAT'ı (CGNAT)
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 169 && p[1] === 254) ||
    p[0] === 0
  );
}

function reset() {
  cached = null;
}

module.exports = { discover, gateway, externalIp, addMapping, removeMapping, localIpFor, isPrivateIp, reset };
