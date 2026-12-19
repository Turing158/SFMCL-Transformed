import type { NetworkProxySettings } from "./types";

export const networkProxyDefaults: NetworkProxySettings = {
  mode: "system",
  protocol: "http",
  host: "127.0.0.1",
  port: 7890,
  username: "",
  password: "",
};

export function networkProxyError(value: NetworkProxySettings): string {
  if (value.mode !== "manual") return "";
  const host = value.host.trim();
  if (
    !host ||
    new TextEncoder().encode(host).length > 253 ||
    /[\s\x00-\x1f\x7f-\x9f/\\@?#]/.test(host)
  )
    return "代理服务器地址必须是主机名或 IP，不能包含协议、端口或路径";
  try {
    const address =
      host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const parsed = new URL(`http://${address}/`);
    if (parsed.port || !parsed.hostname || parsed.pathname !== "/")
      return "代理服务器地址必须是主机名或 IP，不能包含协议、端口或路径";
  } catch {
    return "代理服务器地址无效";
  }
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535)
    return "代理端口必须在 1–65535 之间";
  if (
    new TextEncoder().encode(value.username).length > 255 ||
    new TextEncoder().encode(value.password).length > 255 ||
    /[\x00-\x1f\x7f-\x9f]/.test(value.username + value.password)
  )
    return "代理认证信息不能超过 255 字节或包含控制字符";
  if (!value.username && value.password)
    return "填写代理密码时也需要填写用户名";
  return "";
}

export function prepareNetworkProxy(
  draft = networkProxyDefaults,
  saved = networkProxyDefaults,
): NetworkProxySettings {
  if (networkProxyError({ ...draft, mode: "manual" }))
    return draft.mode === "manual" ? saved : { ...saved, mode: draft.mode };
  return { ...draft, host: draft.host.trim() };
}
