import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import mermaid from "mermaid";

export default defineUnlistedScript(() => {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    suppressErrorRendering: true,
    fontFamily: "Arial, sans-serif",
  });
  return async (source: string) => (await mermaid.render("memo-diagram-" + crypto.randomUUID(), source)).svg;
});
