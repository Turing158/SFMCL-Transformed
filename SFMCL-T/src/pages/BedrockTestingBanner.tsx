import { ExternalLink } from "lucide-react";
import { external } from "../api";
import { Button, ErrorBanner } from "../components";
import { useApp } from "../store";
import "../bedrock.css";

export function BedrockTestingBanner() {
  const app = useApp();
  return (
    <div className="bedrock-testing-banner">
      <ErrorBanner
        message="基岩版的安装和启动功能暂处于测试阶段，如遇问题，请提交 Issues。"
        tone="info"
        compact
      >
        <Button
          onClick={() =>
            void app.run(() =>
              external("https://github.com/Turing158/SFMCL-Transformed/issues"),
            )
          }
        >
          <ExternalLink size={16} aria-hidden="true" />
          提交 Issues
        </Button>
      </ErrorBanner>
    </div>
  );
}
