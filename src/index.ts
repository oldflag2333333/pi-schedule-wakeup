import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, type Component, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";

interface ScheduledWakeup {
  id: string;
  message: string;
  delayInput: string;
  delayMs: number;
  createdAt: number;
  fireAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface WakeupToolDetails {
  id?: string;
  delay?: string;
  delayMs?: number;
  fireAt?: number;
  pendingCount?: number;
  error?: string;
}

interface CancelWakeupDetails {
  cancelled: number;
  id?: string;
  notFound?: boolean;
  pendingCount: number;
}

interface WakeupMessageDetails {
  id?: string;
  delay?: string;
  message?: string;
  createdAt?: number;
  firedAt?: number;
}

const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
const MIN_DELAY_MS = 1000;
const STATUS_KEY = "wakeup";

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text?: string } => typeof part === "object" && part !== null)
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
}

function extractWakeupBody(details: WakeupMessageDetails | undefined, content: unknown): string {
  if (details?.message && details.message.trim()) {
    return details.message.trim();
  }
  const raw = extractTextContent(content).trim();
  return raw.replace(/^\[定时唤醒[^\]]*\]\s*\n?/, "").trim();
}

class OneLineText implements Component {
  private text: string;
  private cachedWidth?: number;
  private cachedLines?: string[];

  constructor(text: string) {
    this.text = text;
  }

  setText(text: string): void {
    if (text === this.text) return;
    this.text = text;
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  render(width: number): readonly string[] {
    if (this.cachedLines && this.cachedWidth === width) {
      return this.cachedLines;
    }
    this.cachedWidth = width;
    const single = collapseWhitespace(this.text);
    this.cachedLines = [truncateToWidth(single, Math.max(1, width), "…")];
    return this.cachedLines;
  }
}

class WakeupShellBox implements Component {
  private child: Component;
  private paddingX: number;
  private paddingTop: number;
  private paddingBottom: number;
  private bgFn: (text: string) => string;

  constructor(
    child: Component,
    paddingX: number,
    paddingTop: number,
    paddingBottom: number,
    bgFn: (text: string) => string,
  ) {
    this.child = child;
    this.paddingX = paddingX;
    this.paddingTop = paddingTop;
    this.paddingBottom = paddingBottom;
    this.bgFn = bgFn;
  }

  getChild(): Component {
    return this.child;
  }

  update(
    child: Component,
    paddingX: number,
    paddingTop: number,
    paddingBottom: number,
    bgFn: (text: string) => string,
  ): void {
    this.child = child;
    this.paddingX = paddingX;
    this.paddingTop = paddingTop;
    this.paddingBottom = paddingBottom;
    this.bgFn = bgFn;
  }

  invalidate(): void {
    this.child.invalidate?.();
  }

  private applyBg(line: string, width: number): string {
    const visLen = visibleWidth(line);
    const padNeeded = Math.max(0, width - visLen);
    return this.bgFn(line + " ".repeat(padNeeded));
  }

  render(width: number): readonly string[] {
    const contentWidth = Math.max(1, width - this.paddingX * 2);
    const leftPad = " ".repeat(this.paddingX);
    const childLines = this.child.render(contentWidth);
    if (childLines.length === 0) return [];

    const result: string[] = [];
    for (let i = 0; i < this.paddingTop; i++) {
      result.push(this.applyBg("", width));
    }
    for (const line of childLines) {
      result.push(this.applyBg(leftPad + line, width));
    }
    for (let i = 0; i < this.paddingBottom; i++) {
      result.push(this.applyBg("", width));
    }
    return result;
  }
}

function renderShell(
  lastComponent: Component | undefined,
  child: Component,
  paddingX: number,
  paddingTop: number,
  paddingBottom: number,
  bgFn: (text: string) => string,
): WakeupShellBox {
  if (lastComponent instanceof WakeupShellBox) {
    lastComponent.update(child, paddingX, paddingTop, paddingBottom, bgFn);
    return lastComponent;
  }
  return new WakeupShellBox(child, paddingX, paddingTop, paddingBottom, bgFn);
}

/**
 * Parse human-readable duration strings such as "30s", "3m", "1.5m", "2m30s", "1h", or plain seconds ("120").
 */
export function parseDelayMs(input: string): number | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const ms = Math.round(Number(raw) * 1000);
    return Number.isFinite(ms) ? ms : null;
  }

  const tokenRe = /(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)/g;
  let totalMs = 0;
  let consumed = "";
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(raw)) !== null) {
    consumed += match[0];
    const value = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(value)) return null;
    if (unit === "ms") totalMs += value;
    else if (unit.startsWith("s")) totalMs += value * 1000;
    else if (unit.startsWith("m")) totalMs += value * 60 * 1000;
    else if (unit.startsWith("h")) totalMs += value * 60 * 60 * 1000;
  }

  if (!consumed || consumed.replace(/\s+/g, "") !== raw.replace(/\s+/g, "")) {
    return null;
  }
  return Math.round(totalMs);
}

function formatRemaining(ms: number): string {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return m > 0 ? `${h}h${m}m` : `${h}h`;
  return s > 0 ? `${m}m${s}s` : `${m}m`;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false });
}

export default function (pi: ExtensionAPI) {
  const pending = new Map<string, ScheduledWakeup>();
  let seq = 0;
  let active = true;

  const clearAll = (): number => {
    const count = pending.size;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
    }
    pending.clear();
    return count;
  };

  pi.on("session_start", async (_event, ctx) => {
    active = true;
    if (ctx.hasUI) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
    }
  });

  pi.on("session_shutdown", async () => {
    active = false;
    clearAll();
  });

  pi.registerMessageRenderer<WakeupMessageDetails>("scheduled-wakeup", (message, { expanded, outputPad }, theme) => {
    const details = message.details;
    const id = details?.id;
    const delay = details?.delay;
    const firedAt = details?.firedAt;
    const body = extractWakeupBody(details, message.content);

    const metaParts: string[] = [];
    if (firedAt) metaParts.push(formatTime(firedAt));
    if (delay) metaParts.push(`延迟 ${delay}`);
    const meta = metaParts.length > 0 ? ` ${theme.fg("muted", `· ${metaParts.join(" · ")}`)}` : "";

    const header =
      theme.fg("customMessageLabel", theme.bold("⏰ 定时唤醒")) +
      (id ? ` ${theme.fg("accent", id)}` : "") +
      meta;

    const box = new Box(outputPad, expanded ? 1 : 0, (t) => theme.bg("customMessageBg", t));

    if (!expanded) {
      const summary = body ? ` ${theme.fg("dim", `· ${collapseWhitespace(body)}`)}` : "";
      box.addChild(new OneLineText(`${header}${summary}`));
      return box;
    }

    const lines = body ? `${header}\n${theme.fg("customMessageText", body)}` : header;
    box.addChild(new Text(lines, 0, 0));
    return box;
  });

  pi.registerTool({
    name: "schedule_wakeup",
    label: "Schedule Wakeup",
    renderShell: "self",
    description:
      "Schedule a one-shot delayed message into the current session. When the delay elapses, the message is delivered as a follow-up and triggers a new turn so the agent can check external progress or resume work automatically.",
    promptSnippet: "Schedule a delayed self-wakeup message (delay + message) into the current session",
    promptGuidelines: [
      "Use schedule_wakeup after delegating or starting asynchronous work in another terminal/job when you want to check progress automatically without waiting on the user to nudge you.",
      "Keep schedule_wakeup message concise and actionable (what to inspect and how to decide next).",
      "When woken by a scheduled-wakeup message, if background work is still running normally with no blocker, call schedule_wakeup again and avoid spamming routine progress to the user.",
    ],
    parameters: Type.Object({
      delay: Type.String({
        description: 'Delay before firing, e.g. "30s", "3m", "1.5m", "2m30s", "1h", or seconds like "120" (1s–24h).',
      }),
      message: Type.String({
        description: "Message injected into the session when the timer fires.",
      }),
    }),
    renderCall(args, theme, context) {
      const delay = typeof args.delay === "string" ? args.delay.trim() : "";
      const rawMessage = typeof args.message === "string" ? args.message.trim() : "";
      const bgFn = context.isError
        ? (t: string) => theme.bg("toolErrorBg", t)
        : (t: string) => theme.bg("customMessageBg", t);
      const header =
        theme.fg("customMessageLabel", theme.bold("⏰ 定时唤醒")) +
        (delay ? ` ${theme.fg("accent", delay)}` : "");
      const padTop = context.expanded ? 1 : 0;
      const prevChild = context.lastComponent instanceof WakeupShellBox ? context.lastComponent.getChild() : undefined;

      if (context.expanded) {
        const body = rawMessage ? `\n${theme.fg("customMessageText", rawMessage)}` : "";
        const text = prevChild instanceof Text ? prevChild : new Text("", 0, 0);
        text.setText(`${header}${body}`);
        return renderShell(context.lastComponent, text, context.outputPad, padTop, 0, bgFn);
      }

      const summary = rawMessage ? ` ${theme.fg("dim", `· ${collapseWhitespace(rawMessage)}`)}` : "";
      const line = `${header}${summary}`;
      const oneLine = prevChild instanceof OneLineText ? prevChild : new OneLineText(line);
      oneLine.setText(line);
      return renderShell(context.lastComponent, oneLine, context.outputPad, padTop, 0, bgFn);
    },
    renderResult(result, { expanded, isPartial }, theme, context) {
      const details = (result.details ?? {}) as WakeupToolDetails;
      const isErr = context.isError || Boolean(details.error);
      const bgFn = isErr
        ? (t: string) => theme.bg("toolErrorBg", t)
        : (t: string) => theme.bg("customMessageBg", t);
      const padBottom = expanded ? 1 : 0;
      const prevChild = context.lastComponent instanceof WakeupShellBox ? context.lastComponent.getChild() : undefined;
      const text = prevChild instanceof Text ? prevChild : new Text("", 0, 0);

      if (isPartial) {
        text.setText(theme.fg("warning", "正在预约定时唤醒…"));
        return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
      }

      if (isErr) {
        const errMsg = details.error || extractTextContent(result.content) || "预约定时唤醒失败";
        text.setText(theme.fg("error", `✗ ${errMsg}`));
        return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
      }

      const id = details.id ? ` ${theme.fg("accent", details.id)}` : "";
      const timePart = details.fireAt ? ` ${theme.fg("muted", `· ${formatTime(details.fireAt)} 触发`)}` : "";
      const countPart =
        details.pendingCount && details.pendingCount > 1
          ? ` ${theme.fg("dim", `(待触发 ${details.pendingCount})`)}`
          : "";
      text.setText(`${theme.fg("success", "✓")} ${theme.fg("customMessageText", "已预约")}${id}${timePart}${countPart}`);
      return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
    },
    async execute(_toolCallId, params) {
      const delayInput = params.delay.trim();
      const delayMs = parseDelayMs(delayInput);
      if (delayMs === null || delayMs < MIN_DELAY_MS || delayMs > MAX_DELAY_MS) {
        const errorText = `Invalid delay "${params.delay}". Use a duration between 1s and 24h (e.g. "30s", "3m", "1h", "120").`;
        return {
          isError: true,
          content: [{ type: "text", text: errorText }],
          details: { error: `延迟格式无效（"${delayInput}"），请使用 1s–24h，例如 30s、3m、1h` } satisfies WakeupToolDetails,
        };
      }

      const text = params.message.trim();
      if (!text) {
        return {
          isError: true,
          content: [{ type: "text", text: "Message must be non-empty." }],
          details: { error: "唤醒消息不能为空" } satisfies WakeupToolDetails,
        };
      }

      const id = `w${++seq}`;
      const createdAt = Date.now();
      const fireAt = createdAt + delayMs;
      const formattedDelay = formatRemaining(delayMs);

      const timer = setTimeout(() => {
        pending.delete(id);
        if (!active) return;
        pi.sendMessage<WakeupMessageDetails>(
          {
            customType: "scheduled-wakeup",
            content: `[定时唤醒 ${id} · 延迟 ${delayInput}]\n${text}`,
            display: true,
            details: { id, delay: delayInput, message: text, createdAt, firedAt: Date.now() },
          },
          {
            triggerTurn: true,
            deliverAs: "followUp",
          },
        );
      }, delayMs);
      timer.unref?.();

      pending.set(id, { id, message: text, delayInput, delayMs, createdAt, fireAt, timer });

      return {
        content: [
          {
            type: "text",
            text: `Scheduled wakeup ${id} in ${formattedDelay} (at ${formatTime(fireAt)}). Pending: ${pending.size}.`,
          },
        ],
        details: { id, delay: delayInput, delayMs, fireAt, pendingCount: pending.size } satisfies WakeupToolDetails,
      };
    },
  });

  pi.registerTool({
    name: "cancel_wakeup",
    label: "Cancel Wakeup",
    renderShell: "self",
    description: "Cancel one pending scheduled wakeup by id, or cancel all pending wakeups when id is omitted.",
    promptSnippet: "Cancel a pending scheduled wakeup by id, or all pending wakeups",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "Specific wakeup id (e.g. w1). Omit to cancel all." })),
    }),
    renderCall(args, theme, context) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      const bgFn = (t: string) => theme.bg("customMessageBg", t);
      const line =
        theme.fg("customMessageLabel", theme.bold(id ? "⏰ 取消定时唤醒" : "⏰ 清空定时唤醒")) +
        (id ? ` ${theme.fg("accent", id)}` : "");
      const padTop = context.expanded ? 1 : 0;
      const prevChild = context.lastComponent instanceof WakeupShellBox ? context.lastComponent.getChild() : undefined;
      const oneLine = prevChild instanceof OneLineText ? prevChild : new OneLineText(line);
      oneLine.setText(line);
      return renderShell(context.lastComponent, oneLine, context.outputPad, padTop, 0, bgFn);
    },
    renderResult(result, { expanded, isPartial }, theme, context) {
      const bgFn = (t: string) => theme.bg("customMessageBg", t);
      const padBottom = expanded ? 1 : 0;
      const prevChild = context.lastComponent instanceof WakeupShellBox ? context.lastComponent.getChild() : undefined;
      const text = prevChild instanceof Text ? prevChild : new Text("", 0, 0);

      if (isPartial) {
        text.setText(theme.fg("warning", "正在取消定时唤醒…"));
        return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
      }
      const details = (result.details ?? { cancelled: 0, pendingCount: 0 }) as CancelWakeupDetails;
      if (details.notFound && details.id) {
        text.setText(theme.fg("muted", `• 未找到待触发的 ${details.id}`));
        return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
      }
      if (details.id && details.cancelled > 0) {
        const rest = details.pendingCount > 0 ? ` ${theme.fg("dim", `(剩余 ${details.pendingCount})`)}` : "";
        text.setText(`${theme.fg("success", "✓")} ${theme.fg("customMessageText", "已取消")} ${theme.fg("accent", details.id)}${rest}`);
        return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
      }
      if (details.cancelled > 0) {
        text.setText(`${theme.fg("success", "✓")} ${theme.fg("customMessageText", `已清空 ${details.cancelled} 个定时唤醒`)}`);
        return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
      }
      text.setText(theme.fg("muted", "• 当前没有待触发的定时唤醒"));
      return renderShell(context.lastComponent, text, context.outputPad, 0, padBottom, bgFn);
    },
    async execute(_toolCallId, params) {
      if (params.id) {
        const item = pending.get(params.id);
        if (!item) {
          return {
            content: [{ type: "text", text: `No pending wakeup found with id "${params.id}". Pending: ${pending.size}.` }],
            details: { cancelled: 0, id: params.id, notFound: true, pendingCount: pending.size } satisfies CancelWakeupDetails,
          };
        }
        clearTimeout(item.timer);
        pending.delete(params.id);
        return {
          content: [{ type: "text", text: `Cancelled wakeup ${params.id}. Pending: ${pending.size}.` }],
          details: { cancelled: 1, id: params.id, pendingCount: pending.size } satisfies CancelWakeupDetails,
        };
      }

      const cancelled = clearAll();
      return {
        content: [{ type: "text", text: `Cancelled ${cancelled} pending wakeup(s).` }],
        details: { cancelled, pendingCount: 0 } satisfies CancelWakeupDetails,
      };
    },
  });

  pi.registerCommand("wakeups", {
    description: "List pending scheduled wakeups, or run '/wakeups clear' / '/wakeups cancel <id>'",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      if (parts[0] === "clear") {
        const n = clearAll();
        ctx.ui.notify(`已清空 ${n} 个定时唤醒`, "info");
        return;
      }
      if (parts[0] === "cancel" && parts[1]) {
        const item = pending.get(parts[1]);
        if (!item) {
          ctx.ui.notify(`未找到定时唤醒 ${parts[1]}`, "warning");
          return;
        }
        clearTimeout(item.timer);
        pending.delete(parts[1]);
        ctx.ui.notify(`已取消定时唤醒 ${parts[1]}`, "info");
        return;
      }

      if (pending.size === 0) {
        ctx.ui.notify("当前没有待触发的定时唤醒", "info");
        return;
      }
      const now = Date.now();
      const lines = [...pending.values()]
        .sort((a, b) => a.fireAt - b.fireAt)
        .map((w) => `${w.id} (${formatRemaining(w.fireAt - now)} @ ${formatTime(w.fireAt)}): ${w.message.slice(0, 60)}`);
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
