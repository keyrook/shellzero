/**
 * Pure helper utilities for ShellZero v0.2.0 SSH Tools:
 *   - SFTP POSIX path helpers & human-readable byte / timestamp formatting
 *   - SSH Port Forwarding (-L / -R / -D) spec builder & display formatter
 *   - Search filtering for Pinned Servers, ~/.ssh/config hosts & known_hosts
 */

export const SFTP_UPLOAD_CHUNK_BYTES = 256 * 1024;
export const SFTP_MAX_TRANSFER_BYTES = 128 * 1024 * 1024;

export function joinRemotePath(dir, name) {
  const cleanName = String(name || "").replace(/^\/+/, "");
  if (!cleanName) return dir || "/";
  if (!dir || dir === "/") return `/${cleanName}`;
  return `${dir.replace(/\/+$/, "")}/${cleanName}`;
}

export function parentRemotePath(p) {
  if (!p || p === "/") return "/";
  const trimmed = p.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return "/";
  return trimmed.slice(0, idx);
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = n / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[u]}`;
}

export function formatUnixTime(sec) {
  const s = Number(sec) || 0;
  if (!s) return "";
  const d = new Date(s * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatBindEndpoint(bindAddr, bindPort) {
  const addr = bindAddr || "127.0.0.1";
  const host = addr.includes(":") && !addr.startsWith("[") ? `[${addr}]` : addr;
  return `${host}:${bindPort}`;
}

export function formatTunnelSummary(tun) {
  const bind = formatBindEndpoint(tun.bind_addr, tun.bind_port);
  if (tun.kind === "dynamic") {
    return `SOCKS5 ${bind}`;
  }
  const target = formatBindEndpoint(tun.target_host, tun.target_port);
  if (tun.kind === "remote") {
    return `${bind} ⇐ ${target}`;
  }
  return `${bind} → ${target}`;
}

export function validateTunnelInput({ kind, bindPort, targetHost, targetPort }) {
  const k = kind === "remote" || kind === "dynamic" ? kind : "local";
  const bp = Number.parseInt(String(bindPort ?? "").trim(), 10);
  if (!Number.isInteger(bp) || bp < 1 || bp > 65535) {
    return { error: "port_range" };
  }
  if (k === "dynamic") {
    return {
      spec: {
        kind: "dynamic",
        bind_addr: "127.0.0.1",
        bind_port: bp,
      },
    };
  }
  const th = String(targetHost ?? "").trim();
  const tp = Number.parseInt(String(targetPort ?? "").trim(), 10);
  if (!th) {
    return { error: "target_host" };
  }
  if (!Number.isInteger(tp) || tp < 1 || tp > 65535) {
    return { error: "port_range" };
  }
  return {
    spec: {
      kind: k,
      bind_addr: "127.0.0.1",
      bind_port: bp,
      target_host: th,
      target_port: tp,
    },
  };
}

export function matchesSSHQuery(item, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const hay = [
    item?.label,
    item?.alias,
    item?.Alias,
    item?.host,
    item?.HostName,
    item?.user,
    item?.User,
    item?.proxy_jump,
    item?.ProxyJump,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}
