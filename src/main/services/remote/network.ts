import type { NetworkInterfaceInfo } from 'node:os';

/**
 * LAN address selection for the pairing QR (REM-12/REM-13 · R8). Phones can
 * only reach a real Wi-Fi/Ethernet/hotspot adapter, so virtual adapters
 * (Hyper-V vEthernet, VirtualBox, VMware, WSL, VPNs…), link-local 169.254.x and
 * loopback are dropped, and the rest is ranked Wi-Fi → Ethernet → other.
 */
export interface LanAddress {
  ip: string;
  iface: string;
}

export type InterfaceMap = NodeJS.Dict<NetworkInterfaceInfo[]>;

const VIRTUAL_IFACE_RE =
  /vEthernet|Hyper-V|VirtualBox|vboxnet|VMware|VMnet|WSL|Docker|Loopback|Tailscale|ZeroTier|Hamachi|TAP-|TAP |TUN|WireGuard|OpenVPN|Npcap|Bluetooth|Pseudo|Teredo|isatap/i;
const WIFI_IFACE_RE = /wi-?fi|wlan|wireless|inal[aá]mbric/i;
// "Local Area Connection* N" (Windows mobile hotspot) ranks as "other", after these.
const WIRED_IFACE_RE = /ethernet|^eth\d|^en\d/i;

function isPrivateIPv4(ip: string): boolean {
  return ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

function rank(addr: LanAddress): number {
  let score = 0;
  if (WIFI_IFACE_RE.test(addr.iface)) score += 30;
  else if (WIRED_IFACE_RE.test(addr.iface)) score += 20;
  if (isPrivateIPv4(addr.ip)) score += 10;
  return score;
}

/** Reachable LAN IPv4 addresses, best first; OS order breaks ties. */
export function pickLanAddresses(interfaces: InterfaceMap): LanAddress[] {
  const found: LanAddress[] = [];
  for (const [iface, list] of Object.entries(interfaces)) {
    if (!list || VIRTUAL_IFACE_RE.test(iface)) continue;
    for (const ni of list) {
      // Node ≥18.0–18.3 reported family as a number (4); accept both.
      const isV4 = ni.family === 'IPv4' || (ni.family as unknown) === 4;
      if (!isV4 || ni.internal) continue;
      if (ni.address.startsWith('169.254.') || ni.address.startsWith('127.')) continue;
      if (!found.some((f) => f.ip === ni.address)) found.push({ ip: ni.address, iface });
    }
  }
  return found
    .map((addr, index) => ({ addr, index, score: rank(addr) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.addr);
}

/** http://<ip>:<port>/ — the page the phone opens. */
export function pageUrl(ip: string, port: number): string {
  return `http://${ip}:${port}/`;
}

/** Pairing URL: the PIN travels in the fragment, which browsers never send. */
export function pairingUrl(ip: string, port: number, pin: string): string {
  return `${pageUrl(ip, port)}#pin=${pin}`;
}
