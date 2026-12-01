// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import MDEditor from "@uiw/react-md-editor";
import { expect, it, vi } from "vitest";
import { readPlannerMemo, toggleMemoTask } from "../src/lms/planner-memo";
import { memoUrl, openMemoFile } from "../src/messaging/open-memo-file";
import { MemoMarkdown, MemoTasks, useMemoPreviewOptions } from "../src/ui/memo-markdown";

const browser = vi.hoisted(() => ({
  runtime: { id: "fixture-extension", sendMessage: vi.fn() },
  extension: { isAllowedFileSchemeAccess: vi.fn() },
  tabs: { create: vi.fn() },
}));
vi.mock("wxt/browser", () => ({ browser }));
vi.mock("../src/ui/memo-diagram", () => ({ MemoDiagram: ({ source }: { source: string }) => <div data-diagram>{source}</div> }));

it("reads untagged Markdown and strips just the legacy first-line marker", () => {
  const body = "# 제목\r\n- [ ] 예시\r\n";
  const header = "<!-- ssu-lms-helper:memo:v1:markdown -->";
  const plain = "<!-- ssu-lms-helper:memo:v1:plain -->";
  expect(readPlannerMemo(body)).toBe(body);
  expect(readPlannerMemo(header + "\r\n" + body)).toBe(body);
  expect(readPlannerMemo(plain + "\n" + header + "\n" + body)).toBe(header + "\n" + body);
  expect(readPlannerMemo(header)).toBe("");
  expect(toggleMemoTask("- \\[x] escaping", 3, false)).toBe("- \\[x] escaping");
});

it("uses source offsets for nested tasks and renders Markdown features through the shared component", async () => {
  const body = [
    "첫 줄\n둘째 줄", "새 문단",
    "# 제목", "`코드`와 $x^2$", "$$x+1$$", "```js\nlet x = 1\n```",
    "> 첫 문단\n> 이어서\n>\n> 두 번째 문단\n>> 중첩 인용",
    "- [ ] 반복\n  - [X] 반복", "각주[^n]\n\n[^n]: 확인",
    "![이미지][img]\n\n[img]: https://example.test/pic.png",
    "```mermaid\nflowchart LR\nA-->B\n```",
    "[웹](https://example.test) [위험](javascript:alert%281%29) [제목으로](#제목)",
    "<script>removed()</script>", "<blockquote>raw quote</blockquote>",
    "**주석 앞 텍스트**<!--rehype:style=color: red;-->",
  ].join("\n\n");
  const node = document.createElement("div");
  const root = createRoot(node);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const toggle = vi.fn();
  try {
    await act(async () => root.render(<MemoMarkdown body={body} onTaskChange={toggle} />));
    const paragraphs = node.querySelectorAll(".wmde-markdown > p");
    expect(paragraphs[0]?.innerHTML).toBe("첫 줄<br>\n둘째 줄");
    expect(paragraphs[1]?.textContent).toBe("새 문단");
    expect(node.querySelector("h1")?.textContent).toBe("제목");
    expect(node.querySelector("pre > code.language-js")?.textContent).toBe("let x = 1\n");
    expect(node.querySelector("pre > code.language-js .token")).not.toBeNull();
    expect(node.querySelectorAll(".wmde-markdown > blockquote")).toHaveLength(1);
    expect(node.querySelectorAll("blockquote > blockquote")).toHaveLength(1);
    expect(node.querySelector("blockquote > p > br")).not.toBeNull();
    expect(node.querySelectorAll("math")).toHaveLength(2);
    expect(node.querySelectorAll('math[display="block"]')).toHaveLength(1);
    expect(node.querySelector("[data-diagram]")?.textContent).toContain("A-->B");
    expect(node.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(node.querySelector("img")?.getAttribute("src")).toBe("https://example.test/pic.png");
    expect(node.querySelector('a[target="_blank"]')?.textContent).toBe("웹");
    expect(node.querySelector("script, [href^='javascript:'], strong[style]")).toBeNull();
    expect(node.textContent).not.toContain("raw quote");
    for (const link of node.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      const fragment = link.hash.slice(1);
      expect(Array.from(node.querySelectorAll("[id]")).some(target =>
        target.id === fragment || target.id === decodeURIComponent(fragment)), fragment).toBe(true);
    }
    expect(node.querySelectorAll("a[data-footnote-ref], a[data-footnote-backref]")).toHaveLength(2);
    expect(node.querySelector("h1 a[href^='#']")).not.toBeNull();
    const checkboxes = node.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => checkboxes[1]!.click());
    expect(toggle).toHaveBeenCalledExactlyOnceWith(body.indexOf("[X]") + 1, false);
    await act(async () => root.render(<MemoMarkdown body={body} />));
    expect(checkboxes[0]?.disabled).toBe(true);

    function DeferredPreview() {
      const options = useMemoPreviewOptions();
      return <MemoTasks.Provider value={{ body: "# 새 초안\n\n" + body, onTaskChange: toggle }}>
        <MDEditor.Markdown source={body} {...options} />
      </MemoTasks.Provider>;
    }
    await act(async () => root.render(<DeferredPreview />));
    const staleCheckbox = node.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(staleCheckbox.disabled).toBe(true);
    await act(async () => staleCheckbox.click());
    expect(toggle).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens local file URLs only for Canvas content scripts with browser access enabled", async () => {
  const href = "file:///G:/Notes/My%20PDF.pdf";
  const sender = { id: browser.runtime.id, url: "https://canvas.ssu.ac.kr/", tab: { id: 2, windowId: 7 } };
  expect(memoUrl("file://server/share/file.pdf")).toBeUndefined();
  expect(memoUrl("https://name:password@example.test")).toBeUndefined();
  expect(await openMemoFile(href, { ...sender, url: "https://example.test" })).toBe("failed");
  browser.extension.isAllowedFileSchemeAccess.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await openMemoFile(href, sender)).toBe("permission");
  expect(browser.tabs.create).not.toHaveBeenCalled();
  expect(await openMemoFile(href, sender)).toBe("opened");
  expect(browser.tabs.create).toHaveBeenCalledExactlyOnceWith({ url: href, windowId: 7 });
});
