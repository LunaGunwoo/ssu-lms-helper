import { useEffect, useState } from "react";
import { browser } from "wxt/browser";

let renderer: Promise<(source: string) => Promise<string>> | undefined;

export function MemoDiagram({ source }: { source: string }) {
  const [result, setResult] = useState<{ source: string; url?: string }>();

  useEffect(() => {
    let active = true;
    let url: string | undefined;
    const timer = setTimeout(async () => {
      try {
        renderer ??= import(/* @vite-ignore */ browser.runtime.getURL("/memo-mermaid.js")).then(module => module.default);
        const render = await renderer;
        if (!active) return;
        const svg = await render(source);
        if (!active) return;
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        setResult({ source, url });
      } catch {
        if (active) setResult({ source });
      }
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);

  if (result?.source !== source) return <p role="status">Mermaid 도식 표시 중</p>;
  if (result.url) {
    return <img className="memo-diagram" src={result.url} alt="Mermaid 도식"
      onError={() => setResult({ source })} />;
  }
  return <>
    <p role="status">Mermaid 도식을 표시하지 못했습니다.</p>
    <pre><code className="language-mermaid">{source}</code></pre>
  </>;
}
