import { createContext, memo, useContext, useId, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import MDEditor, { type MDEditorProps } from "@uiw/react-md-editor";
import { browser } from "wxt/browser";
import remarkBreaks from "remark-breaks";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import type { Parents, Root as MarkdownRoot } from "mdast";
import type { Element, Root } from "hast";
import { memoTaskOffset } from "../lms/planner-memo";
import { memoUrl } from "../messaging/open-memo-file";
import { MemoDiagram } from "./memo-diagram";

function stripMemoHtml() {
  return (tree: MarkdownRoot) => {
    function strip(parent: Parents) {
      for (let index = parent.children.length - 1; index >= 0; index -= 1) {
        const child = parent.children[index]!;
        if (child.type === "html") parent.children.splice(index, 1);
        else if ("children" in child) strip(child);
      }
    }
    strip(tree);
  };
}

function standaloneMath() {
  return (tree: MarkdownRoot, file: { value: unknown }) => {
    for (const paragraph of tree.children) {
      if (paragraph.type !== "paragraph" || paragraph.children.length !== 1) continue;
      const child = paragraph.children[0];
      const offset = child?.position?.start.offset;
      if (child?.type === "inlineMath" && offset !== undefined && String(file.value).startsWith("$$", offset)) {
        paragraph.data = { ...paragraph.data, hName: "div" };
        child.data = {
          hName: "code",
          hProperties: { className: ["language-math", "math-display"] },
          hChildren: [{ type: "text", value: child.value }],
        };
      }
    }
  };
}

const footnote = (node?: Element) =>
  node?.properties.dataFootnoteRef !== undefined || node?.properties.dataFootnoteBackref !== undefined;

function rehypeMemoDetails(prefix: string) {
  return (tree: Root, file: { value: unknown }) => {
    const body = String(file.value);
    function visit(parent: Element | Root) {
      for (const item of parent.children) {
        if (item.type !== "element") continue;
        if (/^h[1-6]$/.test(item.tagName) && typeof item.properties.id === "string") {
          item.properties.id = prefix + "heading-" + item.properties.id;
        }
        if (item.properties.dataFootnoteRef !== undefined) {
          item.properties.ariaDescribedBy = [prefix + "heading-footnote-label"];
        }
        if (item.tagName === "code" && Array.isArray(item.properties.className) &&
          item.properties.className.includes("language-mermaid")) {
          item.data = { ...item.data, memoDiagram: item.children.map(child => child.type === "text" ? child.value : "").join("") };
        }
        if (item.tagName === "li" && item.position?.start.offset !== undefined) {
          const first = item.children.find(node => node.type === "element");
          const checkbox = first?.type === "element" && first.tagName === "p"
            ? first.children.find(node => node.type === "element") : first;
          if (checkbox?.type === "element" && checkbox.tagName === "input" && checkbox.properties.type === "checkbox") {
            const offset = memoTaskOffset(body, item.position.start.offset);
            if (offset !== undefined) {
              // UIW can show an older preview while the textarea already holds newer text.
              checkbox.data = { ...checkbox.data, memoTask: { body, offset } };
              checkbox.properties.ariaLabel = `체크리스트 항목 (줄 ${item.position.start.line})`;
            }
          }
        }
        visit(item);
      }
    }
    visit(tree);
  };
}

function LocalFileLink({ href, children }: { href: string; children: ReactNode }) {
  const [message, setMessage] = useState("");
  return <>
    <button type="button" className="memo-file-link" onClick={async () => {
      const result: unknown = await browser.runtime.sendMessage({ type: "OPEN_MEMO_FILE", href }).catch(() => "failed");
      setMessage(result === "opened" ? "" : result === "permission"
        ? "확장 프로그램 세부정보에서 ‘파일 URL에 대한 액세스 허용’을 켜 주세요."
        : "파일을 열지 못했습니다. 파일 주소와 접근 설정을 확인해 주세요.");
    }}>{children}</button>
    {message && <span role="status">{message}</span>}
  </>;
}

function NoteLink({ href, children, ...props }: ComponentPropsWithoutRef<"a">) {
  const url = memoUrl(href ?? "");
  if (!url) return <>{children}</>;
  if (url.protocol === "file:") return <LocalFileLink href={url.href}>{children}</LocalFileLink>;
  return <a {...props} href={url.href} target={["http:", "https:"].includes(url.protocol) ? "_blank" : undefined}
    rel="noopener noreferrer">{children}</a>;
}

function MemoImage({ src, alt, title }: ComponentPropsWithoutRef<"img">) {
  const [failed, setFailed] = useState(false);
  if (!failed && src?.startsWith("https:")) {
    return <img src={src} alt={alt ?? ""} title={title} loading="lazy" decoding="async"
      referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <NoteLink href={src}>{alt || "이미지 열기"}</NoteLink>;
}

type MemoTaskOptions = {
  onTaskChange?: ((offset: number, checked: boolean) => void) | undefined;
  tasksDisabled?: boolean | undefined;
};
export const MemoTasks = createContext<MemoTaskOptions & { body: string }>({ body: "" });

type PreviewOptions = NonNullable<MDEditorProps["previewOptions"]>;
const components: PreviewOptions["components"] = {
  a: ({ href, node: _node, children, ...props }) => href?.startsWith("#")
    ? <a {...props} href={href} onClick={event => {
      event.preventDefault();
      const fragment = href.slice(1);
      let decoded = fragment;
      try { decoded = decodeURIComponent(fragment); } catch { /* Keep literal percent signs. */ }
      const target = Array.from(event.currentTarget.closest(".wmde-markdown")?.querySelectorAll<HTMLElement>("[id]") ?? [])
        .find(element => element.id === fragment || element.id === decoded);
      target?.scrollIntoView({ block: "nearest" });
      target?.setAttribute("tabindex", "-1");
      target?.focus({ preventScroll: true });
    }}>{children}</a>
    : <NoteLink {...props} href={href}>{children}</NoteLink>,
  img: ({ src, alt, title }) => <MemoImage key={src} src={typeof src === "string" ? src : undefined} alt={alt} title={title} />,
  input: function MemoCheckbox({ node, checked, "aria-label": label }) {
    const { body, onTaskChange, tasksDisabled } = useContext(MemoTasks);
    const task = node?.data?.memoTask;
    const offset = task?.body === body ? task.offset : undefined;
    return <input type="checkbox" checked={!!checked} aria-label={label}
      disabled={!onTaskChange || tasksDisabled || offset === undefined}
      onChange={event => {
        if (offset !== undefined && !tasksDisabled) onTaskChange?.(offset, event.currentTarget.checked);
      }} />;
  },
  pre: ({ node, children, ...props }) => {
    const code = node?.children[0];
    if (code?.type === "element" && code.data?.memoDiagram !== undefined) return <MemoDiagram source={code.data.memoDiagram} />;
    return <pre {...props}>{children}</pre>;
  },
};

declare module "hast" {
  interface ElementData {
    memoTask?: { body: string; offset: number };
    memoDiagram?: string;
  }
}

export function useMemoPreviewOptions(): PreviewOptions {
  const id = useId();
  return useMemo<PreviewOptions>(() => {
    const prefix = "memo-" + id + "-";
    return {
      wrapperElement: { "data-color-mode": "light" },
      remarkPlugins: [stripMemoHtml, remarkMath, standaloneMath, remarkBreaks],
      remarkRehypeOptions: { clobberPrefix: prefix },
      rehypePlugins: [[rehypeMemoDetails, prefix], [rehypeKatex, { output: "mathml", trust: false }]],
      urlTransform: (value, key, node) => key === "href" && value.startsWith("#")
        ? (footnote(node) ? value : "#" + prefix + "heading-" + value.slice(1))
        : memoUrl(value)?.href,
      components,
    };
  }, [id]);
}

export const MemoMarkdown = memo(function MemoMarkdown({ body, onTaskChange, tasksDisabled }: MemoTaskOptions & {
  body: string;
}) {
  const previewOptions = useMemoPreviewOptions();
  return <MemoTasks.Provider value={{ body, onTaskChange, tasksDisabled }}>
    {body.trim() ? <MDEditor.Markdown source={body} {...previewOptions} /> : <p>등록된 내용이 없습니다.</p>}
  </MemoTasks.Provider>;
});
