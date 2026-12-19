import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff as PierreFileDiff, PatchDiff } from "@pierre/diffs/react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChartColumn,
  ChevronRight,
  FileText,
  Send,
  Table2,
  X,
} from "@/lib/icons";
import {
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useState,
} from "react";
import {
  activeTabIndex,
  buttonMessage,
  evaluateAny,
  formatValue,
  formMessage,
  isDetailsOpen,
  isNodeVisible,
  libraryPath,
  numberOf,
  optionValue,
  parseFormula,
  sanitizeShowSpec,
  tabValue,
  type UiCell,
  type UiNode,
  type UiSpec,
  type UiTone,
  walk,
} from "../../../core/ui-spec";
import { CodeBlock } from "@/components/content/code-block";
import { Markdown, FileLinks } from "@/components/content/markdown";
import { Disclosure } from "@/components/kit/disclosure";
import { Tab, Tabs } from "@/components/kit/instrument";
import { type ReplyPlace, ReplyActions } from "@/components/thread/reply-cards";
import { Badge, Btn, Icon, Spinner, Switch } from "@/components/kit/signal";
import { UiChart } from "@/components/thread/ui-chart";
import { DeletedArtifact } from "@/components/content/output-viewer";
import { outputUrl } from "@/lib/api/outputs";
import { useDeletedOutput } from "@/lib/deleted-outputs";
import {
  ANTON_DIFF_UNSAFE_CSS,
  AURA_DIFF_THEMES,
  DiffWorkerProvider,
} from "@/lib/pierre-diffs";
import { loadShowState, saveShowState, type SavedShowState } from "@/lib/show-state";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/* A card from the agent's `show` tool (catalog in src/core/ui-spec.ts); a button or a form's submit sends your next message. */

type Values = Record<string, unknown>;

type ShowState = {
  sessionId: string;
  values: Values;
  set: (name: string, value: unknown) => void;
  tabs: Record<string, number>;
  tabOf: (key: string, fallback: number) => number;
  setTab: (key: string, index: number) => void;
  details: Record<string, boolean>;
  detailOpen: (key: string, fallback: boolean) => boolean;
  setDetailOpen: (key: string, open: boolean) => void;
  /** Buttons and forms can send: the card is settled, in the latest reply, nothing has followed it, and the agent is not working. */
  canSend: boolean;
  streaming: boolean;
  answer: string | null;
  send: (text: string) => void;
  sent: boolean;
};

const ShowState = createContext<ShowState | null>(null);

const TONE_TEXT: Record<UiTone, string> = {
  neutral: "text-(--text-3)",
  accent: "text-(--accent-text)",
  success: "text-(--ok)",
  warning: "text-(--warn)",
  danger: "text-(--bad)",
};

const FIELD = "sg-field h-7 w-full min-w-0 px-2 text-body";

function startingValues(spec: UiSpec): Values {
  const values: Values = {};
  walk(spec.children, (node) => {
    switch (node.type) {
      case "choice":
        values[node.name] = node.multiple
          ? Array.isArray(node.value)
            ? node.value
            : []
          : typeof node.value === "string"
            ? node.value
            : undefined;
        break;
      case "select":
        values[node.name] = node.value ?? optionValue(node.options[0]);
        break;
      case "number":
        values[node.name] = node.value ?? node.min ?? 0;
        break;
      case "toggle":
        values[node.name] = node.value ?? false;
        break;
      case "text_input":
        values[node.name] = node.value ?? "";
        break;
      case "tabs":
        if (node.name && node.tabs[0]) values[node.name] = tabValue(node.tabs[0]);
        break;
      case "chart":
        if (node.name) values[node.name] = node.selected ?? "";
        break;
    }
  });
  return values;
}

function Label({ children }: { children: ReactNode }) {
  return (
    <span className="text-small leading-[16px] text-(--text-2)">
      {children}
    </span>
  );
}

function Stat({ node }: { node: Extract<UiNode, { type: "stat" }> }) {
  const tone =
    node.tone ??
    (node.change?.trim().startsWith("-") || node.change?.trim().startsWith("−")
      ? "danger"
      : node.change?.trim().startsWith("+")
        ? "success"
        : "neutral");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="in-caption truncate">{node.label}</span>
      <span className="flex items-baseline gap-2">
        <span className="in-num text-h2 leading-[24px] font-medium tracking-[-0.01em] text-(--text)">
          {formatValue(node.value, node.format)}
        </span>
        {node.change ? (
          <span className={cn("in-num text-small", TONE_TEXT[tone])}>
            {node.change}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function Table({ node }: { node: Extract<UiNode, { type: "table" }> }) {
  const [sort, setSort] = useState<{ key: string; up: boolean } | null>(null);
  const rows = useMemo(() => {
    if (!sort) return node.rows;
    const compare = (a: UiCell | undefined, b: UiCell | undefined) => {
      const x = numberOf(a);
      const y = numberOf(b);
      if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
      return String(a ?? "").localeCompare(String(b ?? ""), undefined, {
        numeric: true,
      });
    };
    return [...node.rows].sort(
      (a, b) => compare(a[sort.key], b[sort.key]) * (sort.up ? 1 : -1),
    );
  }, [node.rows, sort]);
  const numeric = (key: string, format?: string) =>
    (format && format !== "text") ||
    (node.rows.length > 0 &&
      node.rows.every(
        (row) =>
          row[key] === null ||
          row[key] === undefined ||
          typeof row[key] === "number",
      ));
  return (
    <div className="max-h-[420px] overflow-auto rounded-control border border-(--line)">
      <table className="w-full border-collapse text-small">
        <thead className="sticky top-0 z-[1] bg-(--bg-surface)">
          <tr>
            {node.columns.map((column) => {
              const right = column.align
                ? column.align === "right"
                : numeric(column.key, column.format);
              const sorted = sort?.key === column.key ? sort : null;
              return (
                <th
                  key={column.key}
                  className={cn(
                    "border-b border-(--line) p-0 font-medium",
                    right ? "text-right" : "text-left",
                  )}
                  aria-sort={
                    sorted ? (sorted.up ? "ascending" : "descending") : "none"
                  }
                >
                  <button
                    type="button"
                    onClick={() =>
                      setSort(
                        sorted
                          ? sorted.up
                            ? { key: column.key, up: false }
                            : null
                          : { key: column.key, up: true },
                      )
                    }
                    className={cn(
                      "flex h-8 w-full items-center gap-1 px-2.5 text-(--text-2) outline-none hover:text-(--text) focus-visible:shadow-(--focus-inset)",
                      right && "justify-end",
                    )}
                  >
                    {column.label ?? column.key}
                    {sorted ? (
                      <Icon icon={sorted.up ? ArrowUp : ArrowDown} size={11} />
                    ) : null}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={index}
              className="border-b border-(--line) last:border-b-0 hover:bg-(--bg-hover)"
            >
              {node.columns.map((column) => {
                const right = column.align
                  ? column.align === "right"
                  : numeric(column.key, column.format);
                return (
                  <td
                    key={column.key}
                    className={cn(
                      "h-8 px-2.5 py-1 align-middle text-(--text)",
                      right && "in-num text-right",
                    )}
                  >
                    {formatValue(
                      row[column.key],
                      column.format ??
                        (typeof row[column.key] === "number"
                          ? "number"
                          : "text"),
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Chart({ node }: { node: Extract<UiNode, { type: "chart" }> }) {
  const state = useContext(ShowState);
  const [asTable, setAsTable] = useState(false);
  const selected =
    node.name && state && typeof state.values[node.name] === "string" && state.values[node.name]
      ? String(state.values[node.name])
      : null;
  const onSelect =
    node.name && state && !state.sent
      ? (picked: string | null) => state.set(node.name!, picked ?? "")
      : undefined;
  const table: Extract<UiNode, { type: "table" }> = {
    type: "table",
    columns: [
      { key: node.x },
      ...node.series.map((series) => ({
        key: series.key,
        label: series.label,
        format: node.format,
      })),
    ],
    rows: node.data,
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        {node.title ? (
          <span className="min-w-0 flex-1 truncate text-body font-medium text-(--text)">
            {node.title}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {selected && onSelect ? (
          <button
            type="button"
            onClick={() => onSelect(null)}
            aria-label={`Clear ${selected} selection`}
            className="inline-flex h-5 items-center gap-1 rounded-inner bg-(--accent-soft) px-1.5 text-micro font-medium text-(--accent-text) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
          >
            <span className="max-w-[120px] truncate">{selected}</span>
            <Icon icon={X} size={10} />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setAsTable((current) => !current)}
          aria-label={asTable ? "Show as a chart" : "Show as a table"}
          title={asTable ? "Show as a chart" : "Show as a table"}
          className="inline-flex size-6 items-center justify-center rounded-control text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus)"
        >
          <Icon icon={asTable ? ChartColumn : Table2} size={13} />
        </button>
      </div>
      {asTable ? (
        <Table node={table} />
      ) : (
        <UiChart node={node} selected={selected} onSelect={onSelect} />
      )}
    </div>
  );
}

/** Pieces that need room: in a row they wrap onto their own line before going narrower than 260px. */
const WIDE = new Set<UiNode["type"]>([
  "card",
  "chart",
  "table",
  "timeline",
  "form",
  "diff",
  "code",
  "col",
  "tabs",
  "details",
]);

const ROW_GAP = {
  sm: "gap-x-3 gap-y-2",
  md: "gap-x-6 gap-y-3",
  lg: "gap-x-8 gap-y-4",
} as const;

const ROW_ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
} as const;

const ROW_GRID = {
  2: "grid-cols-1 @min-[360px]/row:grid-cols-2",
  3: "grid-cols-1 @min-[360px]/row:grid-cols-2 @min-[520px]/row:grid-cols-3",
  4: "grid-cols-1 @min-[360px]/row:grid-cols-2 @min-[560px]/row:grid-cols-4",
} as const;

function TabsNode({
  node,
  path,
}: {
  node: Extract<UiNode, { type: "tabs" }>;
  path: string;
}) {
  const state = useContext(ShowState);
  const baseId = useId();
  const active = activeTabIndex(node, state?.values ?? {}, state?.tabs, path);
  if (active < 0) return null;
  const current = node.tabs[active];
  if (!current) return null;
  const select = (index: number) => {
    const tab = node.tabs[index];
    if (!tab || !state) return;
    if (node.name) state.set(node.name, tabValue(tab));
    else state.setTab(path, index);
  };
  return (
    <div className="flex min-w-0 flex-col">
      <Tabs label={node.label ?? node.name ?? "Tabs"}>
        {node.tabs.map((tab, index) => (
          <Tab
            key={`${tab.label}-${index}`}
            id={`${baseId}-tab-${index}`}
            controls={`${baseId}-panel-${index}`}
            on={index === active}
            onSelect={() => select(index)}
          >
            {tab.label}
          </Tab>
        ))}
      </Tabs>
      <div
        role="tabpanel"
        id={`${baseId}-panel-${active}`}
        aria-labelledby={`${baseId}-tab-${active}`}
        className="flex min-w-0 flex-col gap-3 pt-3"
      >
        <Nodes nodes={current.children} path={`${path}.${active}`} />
      </div>
    </div>
  );
}

function DetailsNode({
  node,
  path,
}: {
  node: Extract<UiNode, { type: "details" }>;
  path: string;
}) {
  const state = useContext(ShowState);
  const panelId = useId();
  const open = isDetailsOpen(node, state?.details, path);
  return (
    <div className="min-w-0 rounded-control border border-(--line)">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => state?.setDetailOpen(path, !open)}
        className="flex min-h-8 w-full items-center gap-2 rounded-control px-2.5 py-1.5 text-left text-body font-medium text-(--text-2) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus-inset)"
      >
        <Icon
          icon={ChevronRight}
          size={13}
          className="shrink-0 text-(--text-3) transition-transform duration-(--t) ease-(--ease)"
          style={{ transform: open ? "rotate(90deg)" : "rotate(0)" }}
        />
        <span className="min-w-0 flex-1 truncate">{node.summary}</span>
      </button>
      <Disclosure open={open} id={panelId}>
        <div className="flex min-w-0 flex-col gap-3 border-t border-(--line) px-3 py-2.5">
          <Nodes nodes={node.children} path={path} />
        </div>
      </Disclosure>
    </div>
  );
}

function Timeline({ node }: { node: Extract<UiNode, { type: "timeline" }> }) {
  const DOT = {
    done: "bg-(--ok)",
    active: "bg-(--accent) in-pulse",
    pending: "bg-(--track)",
    failed: "bg-(--bad)",
  } as const;
  return (
    <ol className="relative m-0 flex list-none flex-col gap-2.5 p-0">
      <span
        aria-hidden
        className="absolute top-2 bottom-2 left-[4.5px] w-px bg-(--line-strong)"
      />
      {node.items.map((item, index) => (
        <li key={index} className="relative flex gap-3">
          <span
            className={cn(
              "relative z-[1] mt-[5px] size-2.5 shrink-0 rounded-full ring-[3px] ring-(--bg-surface)",
              DOT[item.state ?? "pending"],
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-baseline gap-2">
              <span
                className={cn(
                  "min-w-0 flex-1 text-body leading-[18px] [overflow-wrap:anywhere]",
                  item.state === "pending"
                    ? "text-(--text-2)"
                    : "text-(--text)",
                )}
              >
                {item.title}
              </span>
              {item.time ? (
                <span className="in-num shrink-0 text-micro text-(--text-3)">
                  {item.time}
                </span>
              ) : null}
            </span>
            {item.detail ? (
              <span className="text-small leading-[17px] text-(--text-3)">
                {item.detail}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Diff({ node }: { node: Extract<UiNode, { type: "diff" }> }) {
  const theme = useTheme();
  const parsed = useMemo(() => parsePatchFiles(node.patch), [node.patch]);
  const files = useMemo(() => parsed.flatMap((patch) => patch.files), [parsed]);
  const options = useMemo(
    () => ({
      theme: AURA_DIFF_THEMES,
      themeType: theme,
      preferredHighlighter: "highlights" as const,
      diffStyle: "unified" as const,
      diffIndicators: "bars" as const,
      lineDiffType: "word-alt" as const,
      disableFileHeader: Boolean(node.path) && files.length === 1,
      overflow: "scroll" as const,
      tokenizeMaxLineLength: 4_000,
      unsafeCSS: ANTON_DIFF_UNSAFE_CSS,
    }),
    [theme, node.path, files.length],
  );
  return (
    <div className="overflow-hidden rounded-control border border-(--line) bg-(--bg-app)">
      {node.path ? (
        <div className="in-caption flex h-7 items-center border-b border-(--line) px-3">
          {node.path}
        </div>
      ) : null}
      {files.length === 0 ? (
        <pre className="m-0 max-h-80 overflow-auto px-3 py-1.5 font-mono text-small leading-[18px] whitespace-pre text-(--text-2)">
          {node.patch}
        </pre>
      ) : (
        <DiffWorkerProvider>
          <div className="anton-diff max-h-80 overflow-auto">
            {parsed.length === 1 && files.length === 1 ? (
              <PatchDiff patch={node.patch} options={options} />
            ) : (
              files.map((file, index) => (
                <PierreFileDiff
                  key={`${file.prevName ?? ""}:${file.name}:${index}`}
                  fileDiff={file}
                  options={options}
                />
              ))
            )}
          </div>
        </DiffWorkerProvider>
      )}
    </div>
  );
}

function FileRef({ node }: { node: Extract<UiNode, { type: "file" }> }) {
  const links = useContext(FileLinks);
  const text = `${node.path}${node.line ? `:${node.line}` : ""}`;
  const body = (
    <>
      <Icon
        icon={FileText}
        size={13}
        className="shrink-0 text-(--text-3)"
      />
      <span className="min-w-0 truncate text-small">
        {node.label ?? text}
      </span>
      {node.label ? (
        <span className="min-w-0 truncate text-micro text-(--text-3)">
          {text}
        </span>
      ) : null}
    </>
  );
  if (!links)
    return <span className="flex min-w-0 items-center gap-2">{body}</span>;
  return (
    <button
      type="button"
      onClick={() => links.open(node.path, node.line)}
      title={`Open ${text} in Files`}
      className="flex h-8 max-w-full min-w-0 items-center gap-2 self-start rounded-card border border-(--line) px-2.5 text-(--accent-text) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
    >
      {body}
    </button>
  );
}

function Formula({ node }: { node: Extract<UiNode, { type: "value" }> }) {
  const state = useContext(ShowState);
  const expr = useMemo(() => {
    try {
      return parseFormula(node.formula);
    } catch {
      return null;
    }
  }, [node.formula]);
  const result = expr ? evaluateAny(expr, state?.values ?? {}) : undefined;
  const formatted =
    typeof result === "string"
      ? result || "–"
      : typeof result === "boolean"
        ? formatValue(result, node.format)
        : typeof result === "number" && Number.isFinite(result)
          ? formatValue(result, node.format ?? "number")
          : "–";
  return (
    <div className="flex min-w-0 flex-col gap-1" aria-live="polite">
      <span className="in-caption truncate">{node.label}</span>
      <span
        className={cn(
          "in-num text-h2 leading-[24px] font-medium tracking-[-0.01em]",
          node.tone ? TONE_TEXT[node.tone] : "text-(--text)",
        )}
      >
        {formatted}
      </span>
    </div>
  );
}

function Choice({ node }: { node: Extract<UiNode, { type: "choice" }> }) {
  const state = useContext(ShowState);
  if (!state) return null;
  const value = state.values[node.name];
  const chosen = (option: string) =>
    Array.isArray(value) ? value.includes(option) : value === option;
  return (
    <fieldset
      className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0"
      disabled={state.sent}
    >
      {node.label ? (
        <legend className="mb-1.5 p-0">
          <Label>{node.label}</Label>
        </legend>
      ) : null}
      <div
        className="flex flex-wrap gap-1.5"
        role={node.multiple ? "group" : "radiogroup"}
        aria-label={node.label ?? node.name}
      >
        {node.options.map((option) => {
          const key = optionValue(option);
          const on = chosen(key);
          return (
            <button
              key={key}
              type="button"
              role={node.multiple ? "checkbox" : "radio"}
              aria-checked={on}
              title={option.detail}
              onClick={() =>
                state.set(
                  node.name,
                  node.multiple
                    ? on
                      ? (value as string[]).filter((item) => item !== key)
                      : [...((value as string[]) ?? []), key]
                    : key,
                )
              }
              className={cn(
                "flex min-h-8 items-center gap-1.5 rounded-card border px-2.5 py-1 text-left text-body outline-none focus-visible:shadow-(--focus) disabled:cursor-default",
                on
                  ? "border-(--accent-line) bg-(--accent-soft) text-(--text)"
                  : "border-(--line) text-(--text-2) hover:bg-(--bg-hover) hover:text-(--text)",
              )}
            >
              {on ? (
                <Icon icon={Check} size={12} className="text-(--accent-text)" />
              ) : null}
              <span className="flex flex-col">
                <span>{option.label}</span>
                {option.detail ? (
                  <span className="text-micro text-(--text-3)">
                    {option.detail}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function NumberInput({ node }: { node: Extract<UiNode, { type: "number" }> }) {
  const state = useContext(ShowState);
  if (!state) return null;
  const value = numberOf(state.values[node.name]);
  const shown = Number.isFinite(value) ? value : "";
  const update = (raw: string) =>
    state.set(node.name, raw === "" ? "" : Number(raw));
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-2">
        <Label>{node.label ?? node.name}</Label>
        {node.slider ? (
          <span className="in-num text-small text-(--text)">{shown}</span>
        ) : null}
      </span>
      {node.slider ? (
        <input
          type="range"
          min={node.min ?? 0}
          max={node.max ?? 100}
          step={node.step ?? 1}
          value={shown}
          disabled={state.sent}
          onChange={(event) => update(event.target.value)}
          className="sg-range w-full accent-(--accent)"
        />
      ) : (
        <input
          type="number"
          min={node.min}
          max={node.max}
          step={node.step}
          value={shown}
          disabled={state.sent}
          onChange={(event) => update(event.target.value)}
          className={cn(FIELD, "in-num")}
        />
      )}
    </label>
  );
}

function SendButton({ node }: { node: Extract<UiNode, { type: "button" }> }) {
  const state = useContext(ShowState);
  if (!state) return null;
  const message = buttonMessage(node);
  const chosen =
    state.answer !== null && state.answer.trim() === message.trim();
  return (
    <Btn
      size="sm"
      variant={
        chosen || (node.primary && state.canSend) ? "primary" : "secondary"
      }
      icon={chosen ? Check : undefined}
      disabled={!state.canSend}
      aria-pressed={state.answer !== null ? chosen : undefined}
      onClick={() => state.send(message)}
      className={cn(
        "self-start",
        state.answer !== null && !chosen && "opacity-55",
      )}
    >
      {node.label}
    </Btn>
  );
}

function Form({
  node,
  path,
}: {
  node: Extract<UiNode, { type: "form" }>;
  path: string;
}) {
  const state = useContext(ShowState);
  const sent =
    state !== null &&
    state.answer !== null &&
    state.answer.startsWith(`Submitted "${node.title}"`);
  const formState = useMemo(
    () => (state ? { ...state, sent: sent || state.answer !== null } : null),
    [state, sent],
  );
  if (!state || !formState) return null;
  return (
    <form
      className="flex min-w-0 flex-col gap-3 rounded-control border border-(--line) p-3"
      aria-label={node.title}
      onSubmit={(event) => {
        event.preventDefault();
        if (state.canSend) state.send(formMessage(node, state.values, { tabs: state.tabs, details: state.details, path }));
      }}
    >
      <span className="text-body font-medium text-(--text)">{node.title}</span>
      <ShowState.Provider value={formState}>
        <Nodes nodes={node.children} path={path} />
      </ShowState.Provider>
      <div className="flex items-center gap-2">
        <Btn
          type="submit"
          size="sm"
          variant={sent ? "secondary" : "primary"}
          icon={sent ? Check : Send}
          disabled={!state.canSend}
        >
          {sent ? "Sent" : (node.submit ?? "Submit")}
        </Btn>
      </div>
    </form>
  );
}

function LibraryImage({
  sessionId,
  path,
  alt,
}: {
  sessionId: string;
  path: string;
  alt: string;
}) {
  const deleted = useDeletedOutput(sessionId, path);
  if (deleted) return <DeletedArtifact path={path} />;
  return (
    <a
      href={outputUrl(sessionId, path)}
      target="_blank"
      rel="noreferrer"
      className="block w-fit"
    >
      <img
        src={outputUrl(sessionId, path)}
        alt={alt}
        className="block max-h-80 max-w-full rounded-control border border-(--line)"
      />
    </a>
  );
}

function NodeView({ node, path }: { node: UiNode; path: string }) {
  const state = useContext(ShowState);
  if (state && !isNodeVisible(node, state.values)) return null;
  switch (node.type) {
    case "card":
      return (
        <section className="flex min-w-0 flex-col gap-3 rounded-control border border-(--line) p-3">
          {node.title || node.caption ? (
            <header className="flex flex-col gap-0.5">
              {node.title ? (
                <span className="text-body font-medium text-(--text)">
                  {node.title}
                </span>
              ) : null}
              {node.caption ? (
                <span className="text-small text-(--text-3)">
                  {node.caption}
                </span>
              ) : null}
            </header>
          ) : null}
          <Nodes nodes={node.children} path={path} />
        </section>
      );
    case "row": {
      const visible = node.children
        .map((child, index) => ({ child, index }))
        .filter(({ child }) => !state || isNodeVisible(child, state.values));
      if (visible.length === 0) return null;
      const gap = ROW_GAP[node.gap ?? "md"];
      const align = node.align ? ROW_ALIGN[node.align] : undefined;
      if (node.columns) {
        return (
          <div className="@container/row min-w-0">
            <div className={cn("grid min-w-0", ROW_GRID[node.columns], gap, align)}>
              {visible.map(({ child, index }) => (
                <div
                  key={index}
                  className={cn(
                    "flex min-w-0 flex-col",
                    child.type === "card" && "*:flex-1",
                  )}
                >
                  <NodeView node={child} path={`${path}.${index}`} />
                </div>
              ))}
            </div>
          </div>
        );
      }
      return (
        <div className={cn("flex min-w-0 flex-wrap", gap, align)}>
          {visible.map(({ child, index }) => (
            // Panels wrap under each other on a narrow reply rather than squeezing; small pieces sit side by side.
            <div
              key={index}
              className={cn(
                "flex min-w-0 flex-1 flex-col",
                WIDE.has(child.type) ? "basis-[260px]" : "basis-[120px]",
                child.type === "card" && "*:flex-1",
              )}
            >
              <NodeView node={child} path={`${path}.${index}`} />
            </div>
          ))}
        </div>
      );
    }
    case "col":
      return (
        <div className="flex min-w-0 flex-col gap-3">
          <Nodes nodes={node.children} path={path} />
        </div>
      );
    case "tabs":
      return <TabsNode node={node} path={path} />;
    case "details":
      return <DetailsNode node={node} path={path} />;
    case "divider":
      return <hr className="m-0 border-0 border-t border-(--line)" />;
    case "text":
      return (
        <div
          className={cn(
            node.muted &&
              "text-(--text-2) [&_.sg-markdown]:text-(--text-2)",
          )}
        >
          <Markdown text={node.text} />
        </div>
      );
    case "stat":
      return <Stat node={node} />;
    case "badge":
      return (
        <span className="self-start">
          <Badge tone={node.tone ?? "neutral"}>{node.label}</Badge>
        </span>
      );
    case "list":
      return (
        <Markdown
          text={node.items
            .map(
              (item, index) =>
                `${node.ordered ? `${index + 1}.` : "-"} ${item.replace(/\n/g, " ")}`,
            )
            .join("\n")}
        />
      );
    case "code":
      return (
        <CodeBlock code={node.code} language={node.language} className="mb-0" />
      );
    case "diff":
      return <Diff node={node} />;
    case "file":
      return <FileRef node={node} />;
    case "image":
      if (!state) return null;
      if (state.streaming) {
        return (
          <div
            role="status"
            className="flex h-28 items-center justify-center gap-2 rounded-control border border-dashed border-(--line) bg-(--bg-app) text-small text-(--text-3)"
          >
            <Spinner size={12} />
            Loading image…
          </div>
        );
      }
      return (
        <LibraryImage
          sessionId={state.sessionId}
          path={libraryPath(node.path)}
          alt={node.alt ?? node.path}
        />
      );
    case "table":
      return <Table node={node} />;
    case "chart":
      return <Chart node={node} />;
    case "progress": {
      const share = Math.min(1, Math.max(0, node.value / (node.max ?? 100)));
      const tone =
        node.tone === "danger"
          ? "bg-(--bad)"
          : node.tone === "warning"
            ? "bg-(--warn)"
            : node.tone === "success"
              ? "bg-(--ok)"
              : "bg-(--accent)";
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="flex items-baseline justify-between gap-2">
            <Label>{node.label}</Label>
            <span className="in-num text-small text-(--text)">
              {Math.round(share * 100)}%
            </span>
          </span>
          <div
            role="progressbar"
            aria-label={node.label}
            aria-valuenow={Math.round(share * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 w-full overflow-hidden rounded-full bg-(--bg-active)"
          >
            <div
              className={cn("h-full rounded-full", tone)}
              style={{ width: `${share * 100}%` }}
            />
          </div>
        </div>
      );
    }
    case "timeline":
      return <Timeline node={node} />;
    case "value":
      return <Formula node={node} />;
    case "button":
      return <SendButton node={node} />;
    case "choice":
      return <Choice node={node} />;
    case "select":
      return state ? (
        <label className="flex min-w-0 flex-col gap-1.5">
          <Label>{node.label ?? node.name}</Label>
          <select
            value={String(state.values[node.name] ?? "")}
            disabled={state.sent}
            onChange={(event) => state.set(node.name, event.target.value)}
            className={FIELD}
          >
            {node.options.map((option) => (
              <option key={optionValue(option)} value={optionValue(option)}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : null;
    case "text_input":
      return state ? (
        <label className="flex min-w-0 flex-col gap-1.5">
          <Label>{node.label ?? node.name}</Label>
          {node.multiline ? (
            <textarea
              value={String(state.values[node.name] ?? "")}
              placeholder={node.placeholder}
              disabled={state.sent}
              rows={3}
              onChange={(event) => state.set(node.name, event.target.value)}
              className={cn(FIELD, "h-auto py-1.5 leading-[18px]")}
            />
          ) : (
            <input
              value={String(state.values[node.name] ?? "")}
              placeholder={node.placeholder}
              disabled={state.sent}
              onChange={(event) => state.set(node.name, event.target.value)}
              className={FIELD}
            />
          )}
        </label>
      ) : null;
    case "number":
      return <NumberInput node={node} />;
    case "toggle":
      return state ? (
        <Switch
          checked={Boolean(state.values[node.name])}
          disabled={state.sent}
          onChange={(on) => state.set(node.name, on)}
          label={node.label}
          className="self-start text-left"
        />
      ) : null;
    case "form":
      return <Form node={node} path={path} />;
    default:
      // A component from a newer catalog than this page knows draws nothing.
      return null;
  }
}

function Nodes({ nodes, path = "" }: { nodes: UiNode[]; path?: string }) {
  return (
    <>
      {nodes.map((node, index) => {
        const nextPath = path ? `${path}.${index}` : String(index);
        return (
          <Fragment key={index}>
            <NodeView node={node} path={nextPath} />
          </Fragment>
        );
      })}
    </>
  );
}

export const ShowCard = memo(function ShowCard({
  sessionId,
  cardId,
  input,
  place,
  streaming = false,
}: {
  sessionId: string;
  cardId?: string;
  input: unknown;
  place: ReplyPlace;
  streaming?: boolean;
}) {
  const spec = useMemo(
    () => sanitizeShowSpec(input, { streaming }),
    [input, streaming],
  );
  const { send, busy } = useContext(ReplyActions);
  const defaults = useMemo(
    () => (spec ? startingValues(spec) : {}),
    [spec],
  );
  const [saved, setSaved] = useState<SavedShowState>(() =>
    loadShowState(sessionId, cardId),
  );
  const updateSaved = useCallback(
    (mutate: (current: SavedShowState) => SavedShowState) => {
      setSaved((current) => {
        const next = mutate(current);
        saveShowState(sessionId, cardId, next);
        return next;
      });
    },
    [sessionId, cardId],
  );
  const values = useMemo<Values>(
    () => ({ ...defaults, ...saved.values }),
    [defaults, saved.values],
  );
  const state = useMemo<ShowState>(
    () => ({
      sessionId,
      values,
      set: (name, value) =>
        updateSaved((current) => ({
          ...current,
          values: { ...current.values, [name]: value },
        })),
      tabs: saved.tabs,
      tabOf: (key, fallback) =>
        Object.prototype.hasOwnProperty.call(saved.tabs, key)
          ? saved.tabs[key]
          : fallback,
      setTab: (key, index) =>
        updateSaved((current) => ({
          ...current,
          tabs: { ...current.tabs, [key]: index },
        })),
      details: saved.details,
      detailOpen: (key, fallback) =>
        Object.prototype.hasOwnProperty.call(saved.details, key)
          ? saved.details[key]
          : fallback,
      setDetailOpen: (key, open) =>
        updateSaved((current) => ({
          ...current,
          details: { ...current.details, [key]: open },
        })),
      canSend: !streaming && place.latest && place.answer === null && !busy,
      streaming,
      answer: place.answer,
      send,
      sent: false,
    }),
    [
      sessionId,
      values,
      saved.tabs,
      saved.details,
      updateSaved,
      streaming,
      place.latest,
      place.answer,
      busy,
      send,
    ],
  );
  if (!spec || spec.children.length === 0) return null;
  // Inputs outside any form only feed formulas, so they stay live after the reply, like a calculator.
  return (
    <ShowState.Provider value={state}>
      <section
        className="in-card flex min-w-0 flex-col gap-3.5 px-4 pt-3.5 pb-4"
        aria-label={spec.title ?? "Card"}
      >
        {spec.title ? (
          <h3 className="m-0 text-body leading-[18px] font-medium text-(--text)">
            {spec.title}
          </h3>
        ) : null}
        <Nodes nodes={spec.children} />
        {streaming ? (
          <div
            role="status"
            className="flex items-center gap-1.5 text-micro text-(--text-3)"
          >
            <Spinner size={11} />
            Drawing…
          </div>
        ) : null}
      </section>
    </ShowState.Provider>
  );
});
