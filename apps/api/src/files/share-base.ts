import type { Request } from "express";
import { networkInterfaces } from "node:os";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

function firstHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.split(",")[0]?.trim() ?? "";
}

function splitHost(host: string): { hostname: string; port: string } {
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return {
      hostname: host.slice(1, end),
      port: host.slice(end + 1).replace(/^:/, "")
    };
  }

  const index = host.lastIndexOf(":");
  if (index > -1) {
    return { hostname: host.slice(0, index), port: host.slice(index + 1) };
  }
  return { hostname: host, port: "" };
}

function lanIPv4(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) return address.address;
    }
  }
  return null;
}

/**
 * 生成手机可访问的 API 地址（含 /api 前缀）。
 * 浏览器用 localhost / 127.0.0.1 访问时，二维码里的地址在手机上无法访问，
 * 因此回退到本机局域网 IPv4；也可通过 FILE_PUBLIC_BASE_URL 显式指定。
 */
export function resolveApiBaseUrl(req: Request): string {
  const configured = process.env.FILE_PUBLIC_BASE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");

  const forwardedProto = firstHeader(req.headers["x-forwarded-proto"]);
  const forwardedHost = firstHeader(req.headers["x-forwarded-host"]);
  const host = forwardedHost || req.headers.host || "";
  const protocol = forwardedProto || req.protocol || "http";
  const { hostname, port } = splitHost(host);

  if (!host || LOOPBACK_HOSTS.has(hostname)) {
    const ip = lanIPv4();
    if (ip) return `${protocol}://${ip}${port ? `:${port}` : ""}/api`;
  }

  return `${protocol}://${host}/api`;
}
