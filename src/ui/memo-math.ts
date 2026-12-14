import type { Root } from "mdast";
import type {} from "micromark-extension-math";
import { markdownLineEnding, markdownSpace } from "micromark-util-character";
import type { Construct, State } from "micromark-util-types";
import remarkMath from "remark-math";
import type {} from "remark-parse";
import type { Processor } from "unified";

const dollar = "$".charCodeAt(0);

// Check before entering a concrete block. Otherwise an unfinished formula can
// prevent micromark from recognizing lists and other containers below it.
function closingFence(source: string, start: number): number | undefined {
  // Do not borrow a later display's opening $$ across a heading, task or code fence.
  const fences = /\${2,}|^[ \t]*(?:`{3,}|~{3,}|#{1,6}(?=\s)|(?:[-+*]|\d{1,9}[.)])[ \t]+\[[ xX\t]\])/gm;
  fences.lastIndex = start + 2;
  for (let match; (match = fences.exec(source));) {
    if (match[0][0] !== "$") return;
    let backslashes = 0;
    while (source[match.index - backslashes - 1] === "\\") backslashes++;
    const end = match.index + backslashes % 2;
    if (fences.lastIndex - end < 2) continue;
    if (fences.lastIndex - end > 2) return;
    // A new opening fence is not a closing fence for this block.
    if (/^[ \t]*(?:\r|\n|$)/.test(source.slice(fences.lastIndex))) return end;
    return;
  }
}

function memoFlow(source: string, original: Construct): Construct {
  return {
    ...original,
    tokenize(effects, ok, nok) {
      const { offset: start, line: openingLine } = this.now();
      if (source.startsWith("$$$", start)) return original.tokenize.call(this, effects, ok, nok);
      if (!source.startsWith("$$", start)) return nok;
      const end = closingFence(source, start);
      if (end === undefined) return nok;
      if (this.interrupt) return ok;

      // Emit remark-math's own tokens, keeping both edge lines in the value.
      const close: State = code => {
        if (this.now().offset >= end + 2 && !markdownSpace(code)) {
          effects.exit("mathFlowFence");
          effects.exit("mathFlow");
          return ok(code);
        }
        effects.consume(code);
        return close;
      };
      const content: State = code => {
        const { offset, line } = this.now();
        // The first line after a list can itself be marked lazy. Only guard continuations.
        if (code === null || (line > openingLine && this.parser.lazy[line])) return nok(code);
        if (offset === end) {
          effects.enter("mathFlowFence");
          return close(code);
        }
        if (markdownLineEnding(code)) {
          effects.enter("lineEnding");
          effects.consume(code);
          effects.exit("lineEnding");
          return content;
        }
        effects.enter("mathFlowValue");
        return value(code);
      };
      const value: State = code => {
        if (code === null || markdownLineEnding(code) || (code === dollar && this.now().offset === end)) {
          effects.exit("mathFlowValue");
          return content(code);
        }
        effects.consume(code);
        return value;
      };
      return code => {
        effects.enter("mathFlow");
        effects.enter("mathFlowFence");
        effects.consume(code);
        return second => {
          effects.consume(second);
          effects.exit("mathFlowFence");
          return content;
        };
      };
    },
  };
}

export function remarkMemoMath(this: Processor) {
  remarkMath.call(this);
  // Override only the dollar flow rule registered by remark-math for this processor.
  const flow = this.data("micromarkExtensions")?.at(-1)?.flow;
  const original = flow?.[dollar];
  const parse = this.parser;
  if (!parse || !flow || !original || Array.isArray(original)) return;
  this.parser = (source, file) => {
    flow[dollar] = memoFlow(source, original);
    try {
      return parse(source, file);
    } finally {
      flow[dollar] = original;
    }
  };

  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    for (const paragraph of tree.children) {
      if (paragraph.type !== "paragraph" || paragraph.children.length !== 1) continue;
      const child = paragraph.children[0];
      if (child?.type !== "inlineMath" || !child.position) continue;
      const { start, end } = child.position;
      if (!source.startsWith("$$", start.offset)) continue;
      if (source.startsWith("$$$", start.offset)) {
        // Preserve the existing display behavior for longer standalone delimiters.
        paragraph.data = { ...paragraph.data, hName: "div" };
        child.data = {
          hName: "code",
          hProperties: { className: ["language-math", "math-display"] },
          hChildren: [{ type: "text", value: child.value }],
        };
      } else {
        // A rejected block (e.g. an escaped closing pair) can still match mathText.
        paragraph.children[0] = { type: "text", position: child.position, value: source.slice(start.offset, end.offset) };
      }
    }
  };
}
