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

async function withPreview(body: string, check: (node: HTMLElement, toggle: ReturnType<typeof vi.fn>) => void | Promise<void>) {
  const node = document.createElement("div");
  const root = createRoot(node);
  const toggle = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(<MemoMarkdown body={body} onTaskChange={toggle} />));
    await check(node, toggle);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
}

it("renders all six sections of a memo with attached multiline math fences", async () => {
  const body = String.raw`### 1. 인라인 수식 (Inline Math)
문장 속에 포함되는 수식 테스트: $e^{i\pi} + 1 = 0$, $a^2 + b^2 = c^2$, $E = mc^2$, 그리고 $\lim_{x \to 0} \frac{\sin x}{x} = 1$ 입니다.

### 2. 기본 연산 및 분수, 거듭제곱근
$$x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}$$

$$1 + \frac{1}{1 + \frac{1}{1 + \frac{1}{1 + x}}}$$

### 3. 극한, 미분, 적분 (Calculus)
$$\int_{-\infty}^{\infty} e^{-x^2} \, dx = \sqrt{\pi}$$

$$f(x) = \sum_{n=0}^{\infty} \frac{f^{(n)}(a)}{n!} (x - a)^n$$

### 4. 다중 줄 정렬 (aligned & gather)
$$\begin{aligned}
(a + b)^2 &= (a + b)(a + b) \\
&= a^2 + 2ab + b^2
\end{aligned}$$

$$\begin{gather}
a_1 = b_1 + c_1 \\
a_2 = b_2 + c_2 - d_2
\end{gather}$$

### 5. 행렬 및 조건부 함수 (Matrices & Cases)
$$R(\theta) = \begin{bmatrix} \cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{bmatrix}$$

$$A = \begin{pmatrix} a_{11} & a_{12} \\ a_{21} & a_{22} \end{pmatrix}, \quad \det(A) = \begin{vmatrix} a_{11} & a_{12} \\ a_{21} & a_{22} \end{vmatrix} = a_{11}a_{22} - a_{12}a_{21}$$

$$f(n) = \begin{cases}
n / 2 & \text{if } n \equiv 0 \pmod{2} \\
3n + 1 & \text{if } n \equiv 1 \pmod{2}
\end{cases}$$

### 6. 그리스 문자 및 집합/논리 기호
$$\alpha, \beta, \gamma, \delta, \epsilon, \varepsilon, \theta, \lambda, \mu, \pi, \sigma, \phi, \varphi, \omega \quad \Gamma, \Delta, \Theta, \Lambda, \Sigma, \Omega$$

$$\forall x \in \mathbb{R}, \exists y \in \mathbb{N} \text{ s.t. } A \cup B \neq \emptyset \implies A \subset C \iff x \equiv y \pmod{m}$$`;
  await withPreview(body, node => {
    expect(node.querySelectorAll("h3")).toHaveLength(6);
    expect(node.querySelectorAll("p .katex")).toHaveLength(4);
    expect(node.querySelectorAll(".katex-display")).toHaveLength(11);
    expect(node.querySelector(".katex-error")).toBeNull();
    expect(Array.from(node.querySelectorAll(".katex-display annotation"), n => n.textContent))
      .toEqual(Array.from(body.matchAll(/\$\$([\s\S]*?)\$\$/g), m => m[1]));
  });
});

it.each(["\n", "\r\n"])("keeps math boundaries and original task offsets with %j", async eol => {
  const matrix = String.raw`\begin{Vmatrix}
x & y \\
z & v
\end{Vmatrix}`;
  const body = [
    "본문", "$$" + matrix + "$$", "$$x", "+y", "$$  ", "$$", "z$$", "$$", "a", "", "+b", "$$",
    "다음 문단", "", "- [ ] 할 일",
  ].join("\n").replaceAll("\n", eol);
  await withPreview(body, async (node, toggle) => {
    expect(Array.from(node.querySelectorAll(".katex-display annotation"), n => n.textContent))
      .toEqual([matrix, "x\n+y", "z", "a\n\n+b"]);
    expect(node.textContent).toContain("다음 문단");
    await act(async () => node.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(toggle).toHaveBeenCalledExactlyOnceWith(body.indexOf("[ ]") + 1, true);
  });
});

it("leaves code, escaped markers and longer fences alone and isolates invalid math", async () => {
  const body = [
    "`$$inline$$`", "```\n$$code$$\n```", "```mermaid\n$$diagram$$\n```",
    "\\$\\$escaped\\$\\$", "$$$\nx\n$$$", "$$\\frac{$$", "$$ok$$",
  ].join("\n\n");
  await withPreview(body, node => {
    expect(node.querySelector("p code")?.textContent).toBe("$$inline$$");
    expect(node.querySelector("pre code")?.textContent).toContain("$$code$$");
    expect(node.querySelector("[data-diagram]")?.textContent).toContain("$$diagram$$");
    expect(node.textContent).toContain("$$escaped$$");
    expect(node.querySelectorAll(".katex-error")).toHaveLength(1);
    expect(Array.from(node.querySelectorAll(".katex-display annotation"), n => n.textContent)).toEqual(["x", "ok"]);
  });
});

it.each(["$$unfinished", "$$\nx", "$$x\\$$"])("preserves later Markdown after %s", async opening => {
  await withPreview(opening + "\n\n### 제목\n\n- [ ] 할 일\n\n$$\ny\n$$", node => {
    expect(node.querySelector("h3")?.textContent).toBe("제목");
    expect(node.querySelector("input[type=checkbox]")).not.toBeNull();
    expect(node.querySelectorAll(".katex")).toHaveLength(1);
    expect(node.querySelector(".katex-display annotation")?.textContent).toBe("y");
  });
});

it("preserves blockquote and list boundaries around math", async () => {
  await withPreview("> $$a\n> +b$$\n\n- $$c\n  +d$$\n- [ ] 뒤 항목", node => {
    expect(node.querySelector("blockquote .katex-display annotation")?.textContent).toBe("a\n+b");
    expect(node.querySelector("li .katex-display annotation")?.textContent).toBe("c\n+d");
    expect(node.querySelector("li input[type=checkbox]")).not.toBeNull();
  });
});

it("renders visual KaTeX with accessible MathML and preserves aligned rows", async () => {
  const body = [
    "본문 $\\sqrt{x}$ 본문", "$$x+1$$",
    String.raw`$$
\begin{align}
f(x) &= (x+2)^2 \\
    &= x^2 + 4x + 4
\end{align}
$$`,
    "$\\frac{$ 뒤 문장",
  ].join("\n\n");
  await withPreview(body, node => {
    expect(node.querySelectorAll('.katex-html[aria-hidden="true"]')).toHaveLength(3);
    expect(node.querySelectorAll(".katex-mathml > math")).toHaveLength(3);
    expect(node.querySelector("p .katex-html svg path")).not.toBeNull();
    expect(node.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(node.querySelector(".katex-display .col-align-r")?.textContent).toContain("f(x)");
    expect(node.querySelectorAll(".katex-display .col-align-l .mrel")).toHaveLength(2);
    expect(node.querySelector(".katex-error")).not.toBeNull();
    expect(node.textContent).toContain("뒤 문장");
  });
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
