import { useRef, type KeyboardEvent } from "react";
import MDEditor, { commands, insertTextAtPosition, type ICommand } from "@uiw/react-md-editor";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { toggleMemoTask } from "../lms/planner-memo";
import { MemoTasks, useMemoPreviewOptions } from "./memo-markdown";

function includesLine(node: Nodes, start: number, end: number) {
  return (node.position?.start.offset ?? Infinity) <= end &&
    (node.position?.end.offset ?? -1) >= start;
}

function quoteDepth(node: Nodes, start: number, end: number, depth = 0): number {
  if (node.type === "code") return 0;
  if (node.type === "blockquote") depth += 1;
  const child = "children" in node && node.children.find(child => includesLine(child, start, end));
  return child ? quoteDepth(child, start, end, depth) : depth;
}

function quoteLine(text: string, cursor: number) {
  const start = cursor === 0 ? 0 : text.lastIndexOf("\n", cursor - 1) + 1;
  const nextLine = text.indexOf("\n", cursor);
  const end = nextLine < 0 ? text.length : nextLine;
  const line = text.slice(start, end);
  const markers = /^[ \t]*(?:>[ \t]*)+/.exec(line)?.[0];
  if (!markers) return;
  const offsets = Array.from(markers.matchAll(/>/g), match => match.index);
  const depth = Math.min(offsets.length, quoteDepth(fromMarkdown(text), start, end));
  if (!depth) return;
  const markerEnd = offsets[depth - 1]! + 1;
  return {
    start,
    end,
    prefix: line.slice(0, markerEnd) + " ",
    outerPrefix: depth > 1 ? line.slice(0, offsets[depth - 2]! + 1) + " " : "",
    empty: !line.slice(markerEnd).trim(),
  };
}

const quoteCommand: ICommand = {
  ...commands.quote,
  execute(state, api) {
    const collapsed = state.selection.start === state.selection.end;
    const current = collapsed && quoteLine(state.text, state.selection.start);
    if (current && current.empty) {
      api.setSelectionRange({ start: current.end, end: current.end });
      return;
    }
    commands.quote.execute?.(state, api);
    const { value, selectionStart, selectionEnd } = api.textArea;
    if (collapsed && value !== state.text &&
      value.slice(selectionStart, selectionEnd) === commands.quote.prefix) {
      api.setSelectionRange({ start: selectionEnd, end: selectionEnd });
    }
  },
};

function filterCommands(command: ICommand, isExtra: boolean): false | ICommand {
  if (isExtra && (command === commands.fullscreen || command === commands.divider)) return false;
  return command === commands.quote ? quoteCommand : command;
}

function continueQuote(event: KeyboardEvent<HTMLTextAreaElement>) {
  const input = event.currentTarget;
  if (input.selectionStart !== input.selectionEnd) return;
  const line = quoteLine(input.value, input.selectionEnd);
  if (!line || input.selectionEnd !== line.end) return;
  event.preventDefault();
  event.stopPropagation();
  if (line.empty) input.setSelectionRange(line.start, line.end);
  insertTextAtPosition(input, line.empty ? line.outerPrefix : "\n" + line.prefix);
}

function indent(event: KeyboardEvent<HTMLTextAreaElement>) {
  const input = event.currentTarget;
  const { value, selectionStart, selectionEnd, selectionDirection } = input;
  const start = selectionStart === 0 ? 0 : value.lastIndexOf("\n", selectionStart - 1) + 1;
  const ending = value.indexOf("\n", Math.max(selectionStart, selectionEnd - 1));
  const end = ending < 0 ? value.length : ending;
  let cursor = start;
  let nextStart = selectionStart;
  let nextEnd = selectionEnd;
  const original = value.slice(start, end);
  const replacement = original.split("\n").map(line => {
    const removed = event.shiftKey ? line.match(/^(?:\t| {1,4})/)?.[0].length ?? 0 : 0;
    const added = event.shiftKey ? "" : "    ";
    if (cursor <= selectionStart) nextStart += added.length - Math.min(removed, selectionStart - cursor);
    if (cursor <= selectionEnd) nextEnd += added.length - Math.min(removed, selectionEnd - cursor);
    cursor += line.length + 1;
    return added + line.slice(removed);
  }).join("\n");
  if (replacement !== original) {
    input.setSelectionRange(start, end);
    insertTextAtPosition(input, replacement);
    input.setSelectionRange(nextStart, nextEnd, selectionDirection);
  }
}

export function PlannerMemoEditor({ id, details, disabled, update }: {
  id: string;
  details: string;
  disabled: boolean;
  update: (details: string) => void;
}) {
  const allowTab = useRef(false);
  const previewOptions = useMemoPreviewOptions();

  function onTaskChange(offset: number, checked: boolean) {
    const next = toggleMemoTask(details, offset, checked);
    if (next !== details) update(next);
  }

  return <MemoTasks.Provider value={{ body: details, tasksDisabled: disabled, onTaskChange }}>
    <MDEditor className="memo-editor" data-color-mode="light" preview="live"
      value={details} onChange={update}
      id={id} aria-describedby={id + "-keys"}
      height={224} minHeight={112} maxHeight={560} disabled={disabled}
      commandsFilter={filterCommands} previewOptions={previewOptions}
      overflow={false} defaultTabEnable
      textareaProps={{
        onBlur: () => { allowTab.current = false; },
        onKeyDownCapture(event) {
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "Escape" && !allowTab.current) {
            allowTab.current = true;
            event.preventDefault();
            event.stopPropagation();
          } else if (event.key === "Tab" && !allowTab.current) {
            event.preventDefault();
            event.stopPropagation();
            indent(event);
          } else if (event.key === "Enter" && !event.shiftKey) {
            continueQuote(event);
          }
        },
      }}
    />
    <small id={id + "-keys"} hidden>Tab 들여쓰기 · Shift+Tab 내어쓰기 · Esc 후 Tab으로 이동</small>
  </MemoTasks.Provider>;
}
