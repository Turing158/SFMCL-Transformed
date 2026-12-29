import { PixelFrame } from "./components";
import { useId } from "react";
import { Input, NumberInput, Select } from "./controls";
import { networkProxyDefaults, networkProxyError } from "./networkProxy";
import type { NetworkProxySettings } from "./types";

export function NetworkProxyFields({
  value = networkProxyDefaults,
  onChange,
}: {
  value: NetworkProxySettings | undefined;
  onChange: (value: NetworkProxySettings) => void;
}) {
  const portId = useId();
  const change = <K extends keyof NetworkProxySettings>(
    key: K,
    next: NetworkProxySettings[K],
  ) => onChange({ ...value, [key]: next });
  const error = networkProxyError(value);
  return (
    <section
      className="panel settings-section has-surface"
      aria-label="网络代理"
    >
      <PixelFrame />
      <h2>网络代理</h2>
      <label className="field">
        代理模式
        <Select
          aria-label="代理模式"
          value={value.mode}
          onValueChange={(mode) =>
            change("mode", mode as NetworkProxySettings["mode"])
          }
        >
          <option value="system">跟随系统（默认）</option>
          <option value="direct">不使用代理</option>
          <option value="manual">手动配置</option>
        </Select>
      </label>
      <div
        className="network-proxy-disclosure"
        data-open={value.mode === "manual"}
        aria-hidden={value.mode !== "manual"}
        inert={value.mode !== "manual"}
      >
        <div className="network-proxy-disclosure-clip">
          <div className="form-grid">
            <label className="field">
              代理协议
              <Select
                aria-label="代理协议"
                value={value.protocol}
                onValueChange={(protocol) =>
                  change(
                    "protocol",
                    protocol as NetworkProxySettings["protocol"],
                  )
                }
              >
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
                <option value="socks5">SOCKS5</option>
              </Select>
            </label>
            <label className="field">
              代理服务器地址
              <Input
                aria-label="代理服务器地址"
                value={value.host}
                placeholder="127.0.0.1 或 proxy.example.com"
                spellCheck={false}
                onChange={(event) => change("host", event.target.value)}
              />
            </label>
            <div className="field">
              <label htmlFor={portId}>代理端口</label>
              <NumberInput
                id={portId}
                aria-label="代理端口"
                min={1}
                max={65535}
                clampOnBlur={false}
                value={value.port}
                onValueChange={(port) => change("port", port)}
              />
            </div>
          </div>
          <div className="form-grid">
            <label className="field">
              代理用户名（可选）
              <Input
                aria-label="代理用户名（可选）"
                autoComplete="off"
                value={value.username}
                onChange={(event) => change("username", event.target.value)}
              />
            </label>
            <label className="field">
              代理密码（可选）
              <Input
                aria-label="代理密码（可选）"
                type="password"
                autoComplete="new-password"
                value={value.password}
                onChange={(event) => change("password", event.target.value)}
              />
            </label>
          </div>
          {error && (
            <p className="network-proxy-error" role="alert">
              {error}；此代理配置暂未保存。
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
