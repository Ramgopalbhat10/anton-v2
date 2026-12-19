import { type KeyboardEvent, useId, useMemo, useState } from "react";
import {
  formatValue,
  type UiCell,
  type UiFormat,
  type UiNode,
} from "../../../core/ui-spec";
import { useElementSize } from "@/lib/use-element-size";
import { cn } from "@/lib/utils";

/* Series take the data colours in a fixed order; a donut's slices past five fold into "Other". */

type ChartNode = Extract<UiNode, { type: "chart" }>;

type ChartSelectProps = {
  selected?: string | null;
  onSelect?: (xValue: string | null) => void;
};

/** Series colours in their fixed order; the sixth data colour is grey and stays for "Other". */
const SERIES = [
  "var(--data-1)",
  "var(--data-2)",
  "var(--data-3)",
  "var(--data-4)",
  "var(--data-5)",
];
const OTHER = "var(--data-6)";

const GUTTER = { left: 44, right: 8, top: 14, bottom: 24 };
const HEIGHT = 200;

const num = (value: UiCell | undefined) =>
  typeof value === "number"
    ? value
    : typeof value === "string" &&
        value.trim() &&
        Number.isFinite(Number(value))
      ? Number(value)
      : null;

/** Three or four round ticks across [low, high], the step a 1, 2 or 5 times a power of ten. */
export function rangeTicks(low: number, high: number): number[] {
  const span = high - low || Math.abs(high) || 1;
  const raw = span / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 5, 10]
      .map((factor) => factor * power)
      .find((value) => value >= raw) ?? raw;
  const ticks: number[] = [];
  for (
    let tick = Math.floor(low / step) * step;
    tick <= high + step * 1e-9;
    tick += step
  )
    ticks.push(Math.round(tick / step) * step);
  if (ticks[ticks.length - 1] < high)
    ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function axisLabel(value: number, format?: UiFormat): string {
  if (format === "percent" || format === "currency" || format === "duration")
    return formatValue(value, format);
  const size = Math.abs(value);
  if (size >= 1e9) return `${+(value / 1e9).toFixed(1)}B`;
  if (size >= 1e6) return `${+(value / 1e6).toFixed(1)}M`;
  if (size >= 1e3) return `${+(value / 1e3).toFixed(1)}K`;
  return `${+value.toFixed(2)}`;
}

function Legend({
  items,
}: {
  items: Array<{ label: string; color: string; value?: string }>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-small text-(--text-2)">
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5">
          <span
            className="size-2 shrink-0 rounded-mark"
            style={{ background: item.color }}
          />
          {item.label}
          {item.value ? (
            <span className="in-num text-(--text-3)">{item.value}</span>
          ) : null}
        </span>
      ))}
    </div>
  );
}

function barPath(
  x: number,
  width: number,
  from: number,
  to: number,
  round: boolean,
): string {
  const up = to < from;
  const height = Math.abs(from - to);
  const r = round ? Math.min(4, width / 2, height) : 0;
  const top = Math.min(from, to);
  const bottom = Math.max(from, to);
  if (!r) return `M${x},${top}h${width}v${height}h${-width}Z`;
  return up
    ? `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${bottom}Z`
    : `M${x},${top}H${x + width}V${bottom - r}Q${x + width},${bottom} ${x + width - r},${bottom}H${x + r}Q${x},${bottom} ${x},${bottom - r}Z`;
}

function HorizontalBarChart({
  node,
  selected,
  onSelect,
}: { node: ChartNode } & ChartSelectProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const series = node.series.slice(0, SERIES.length);
  const rows = useMemo(
    () =>
      node.data.map((row) => ({
        label: String(row[node.x] ?? ""),
        values: series.map((item) => num(row[item.key])),
      })),
    [node.data, node.x, series],
  );
  const scale = useMemo(() => {
    const all = rows.flatMap((row) =>
      row.values.filter((value): value is number => value !== null),
    );
    const min = Math.min(0, ...all);
    const max = Math.max(0, ...all);
    const hasNegative = min < 0;
    const span = max - min || 1;
    const zeroPct = hasNegative ? (-min / span) * 100 : 0;
    return { hasNegative, span, zeroPct };
  }, [rows]);
  const selectedIndex = selected
    ? rows.findIndex((row) => row.label === selected)
    : -1;
  const highlight = hovered ?? (selectedIndex >= 0 ? selectedIndex : null);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        role="figure"
        aria-label={node.title ?? "horizontal-bar chart"}
        className="flex min-w-0 flex-col gap-1"
        onPointerLeave={() => setHovered(null)}
      >
        {rows.map((row, index) => {
          const isSelected = Boolean(selected && row.label === selected);
          const dim = highlight !== null && highlight !== index;
          const toggle = () =>
            onSelect?.(isSelected ? null : row.label);
          const content = (
            <>
              <span
                className={cn(
                  "min-w-0 truncate text-left text-small",
                  isSelected ? "font-medium text-(--text)" : "text-(--text-2)",
                )}
                title={row.label}
              >
                {row.label}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                {row.values.map((value, at) => {
                  const positive = value !== null && value > 0;
                  const negative = value !== null && value < 0;
                  const width = positive
                    ? Math.min(
                        100 - scale.zeroPct,
                        Math.max(2, (value / scale.span) * 100),
                      )
                    : negative
                      ? Math.min(
                          scale.zeroPct,
                          Math.max(2, (-value / scale.span) * 100),
                        )
                      : 0;
                  const left = negative ? scale.zeroPct - width : scale.zeroPct;
                  return (
                    <span
                      key={series[at].key}
                      className="flex items-center gap-2"
                    >
                      <span className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-(--bg-active)">
                        <span
                          data-bar={series[at].key}
                          className={cn(
                            "absolute inset-y-0 block",
                            scale.hasNegative
                              ? negative
                                ? "rounded-l-full"
                                : "rounded-r-full"
                              : "rounded-full",
                          )}
                          style={{
                            left: `${left}%`,
                            width: `${width}%`,
                            background: SERIES[at],
                          }}
                        />
                        {scale.hasNegative ? (
                          <span
                            aria-hidden
                            data-baseline="zero"
                            className="pointer-events-none absolute inset-y-0 w-px bg-(--line-strong)"
                            style={{
                              left: `${scale.zeroPct}%`,
                              transform:
                                scale.zeroPct >= 100
                                  ? "translateX(-1px)"
                                  : undefined,
                            }}
                          />
                        ) : null}
                      </span>
                      <span className="in-num w-16 shrink-0 text-right text-micro text-(--text)">
                        {value === null
                          ? "–"
                          : formatValue(value, node.format || "number")}
                      </span>
                    </span>
                  );
                })}
              </span>
            </>
          );
          const rowClass = cn(
            "grid w-full min-w-0 grid-cols-[minmax(88px,36%)_minmax(0,1fr)] items-center gap-3 rounded-control px-2 py-1.5 text-left transition-opacity duration-(--t-fast)",
            dim && "opacity-45",
            isSelected
              ? "bg-(--accent-soft) shadow-[inset_0_0_0_1px_var(--accent-line)]"
              : "hover:bg-(--bg-hover)",
          );
          return onSelect ? (
            <button
              key={`${row.label}-${index}`}
              type="button"
              aria-pressed={isSelected}
              onPointerEnter={() => setHovered(index)}
              onClick={toggle}
              className={cn(
                rowClass,
                "cursor-pointer outline-none focus-visible:shadow-(--focus)",
              )}
            >
              {content}
            </button>
          ) : (
            <div
              key={`${row.label}-${index}`}
              onPointerEnter={() => setHovered(index)}
              className={rowClass}
            >
              {content}
            </div>
          );
        })}
      </div>
      {series.length > 1 ? (
        <Legend
          items={series.map((item, at) => ({
            label: item.label ?? item.key,
            color: SERIES[at],
          }))}
        />
      ) : null}
    </div>
  );
}

function CartesianChart({
  node,
  selected,
  onSelect,
}: { node: ChartNode } & ChartSelectProps) {
  const [box, { width }] = useElementSize<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [lastAction, setLastAction] = useState<{
    label: string;
    action: "selected" | "cleared";
  } | null>(null);
  const hintId = useId();
  const stacked = node.kind === "stacked-bar";
  const bars = node.kind === "bar" || stacked;
  const series = node.series.slice(0, SERIES.length);
  const labels = node.data.map((row) => String(row[node.x] ?? ""));
  const values = node.data.map((row) =>
    series.map((item) => num(row[item.key])),
  );

  const domain = useMemo(() => {
    const totals = values.map((row) =>
      stacked
        ? [
            row.reduce<number>(
              (sum, value) => sum + Math.max(0, value ?? 0),
              0,
            ),
            row.reduce<number>(
              (sum, value) => sum + Math.min(0, value ?? 0),
              0,
            ),
          ]
        : row.filter((value): value is number => value !== null),
    );
    const all = totals.flat();
    const low = Math.min(0, ...all);
    const high = Math.max(0, ...all);
    const ticks = rangeTicks(low, high === low ? low + 1 : high);
    return { ticks, low: ticks[0], high: ticks[ticks.length - 1] };
  }, [node.data, node.series, stacked]);

  const plotW = Math.max(0, width - GUTTER.left - GUTTER.right);
  const plotH = HEIGHT - GUTTER.top - GUTTER.bottom;
  const count = labels.length;
  const band = count ? plotW / count : 0;
  const y = (value: number) =>
    GUTTER.top +
    plotH -
    ((value - domain.low) / (domain.high - domain.low || 1)) * plotH;
  const x = (index: number) =>
    bars
      ? GUTTER.left + band * index + band / 2
      : GUTTER.left + (count > 1 ? (plotW * index) / (count - 1) : plotW / 2);
  const groupW = Math.min(
    band * 0.7,
    bars && !stacked ? 24 * series.length + 2 * (series.length - 1) : 24,
  );
  const barW = stacked
    ? Math.max(2, Math.min(24, band * 0.62))
    : Math.max(2, (groupW - 2 * (series.length - 1)) / series.length);
  // Labels along the bottom thin out so they never collide.
  const every = Math.max(1, Math.ceil((count * 64) / Math.max(1, plotW)));

  const selectedIndex = selected ? labels.indexOf(selected) : -1;
  const highlight = active ?? (selectedIndex >= 0 ? selectedIndex : null);

  const hoverIndex = (index: number) => {
    if (index !== active) setLastAction(null);
    setActive(index);
  };

  const pickIndex = (index: number) => {
    if (!onSelect || index < 0 || index >= labels.length) return;
    const label = labels[index];
    const clearing = selected === label;
    setLastAction({ label, action: clearing ? "cleared" : "selected" });
    onSelect(clearing ? null : label);
  };

  function onKeyDown(event: KeyboardEvent) {
    if (onSelect && (event.key === "Enter" || event.key === " ")) {
      if (count > 0) {
        event.preventDefault();
        const target = highlight ?? 0;
        setActive(target);
        pickIndex(target);
      }
      return;
    }
    if (event.key === "Escape") {
      setActive(null);
      setLastAction(null);
      return;
    }
    if (event.key === "Home" && count > 0) {
      event.preventDefault();
      setLastAction(null);
      setActive(0);
      return;
    }
    if (event.key === "End" && count > 0) {
      event.preventDefault();
      setLastAction(null);
      setActive(count - 1);
      return;
    }
    const step =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step || count === 0) return;
    event.preventDefault();
    setLastAction(null);
    setActive((index) => {
      const base = index ?? (selectedIndex >= 0 ? selectedIndex : null);
      if (base === null) return step > 0 ? 0 : count - 1;
      return Math.min(count - 1, Math.max(0, base + step));
    });
  }

  const current =
    active === null ? null : { label: labels[active], values: values[active] };
  const liveText =
    lastAction &&
    lastAction.action === "selected" &&
    selected === lastAction.label
      ? `Selected ${lastAction.label}`
      : lastAction &&
          lastAction.action === "cleared" &&
          selected !== lastAction.label
        ? `Cleared ${lastAction.label} selection`
        : current
          ? `${current.label}: ${series.map((item, at) => `${item.label ?? item.key} ${formatValue(current.values[at], node.format || "number")}`).join(", ")}${selected === current.label ? ", selected" : ""}`
          : selected
            ? `Selected ${selected}`
            : "";
  return (
    <div className="flex flex-col gap-2">
      <div
        ref={box}
        role="figure"
        aria-label={node.title ?? `${node.kind} chart`}
        aria-roledescription={onSelect ? "interactive chart" : undefined}
        aria-describedby={onSelect ? hintId : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setActive(null);
          setLastAction(null);
        }}
        onPointerLeave={() => {
          setActive(null);
          setLastAction(null);
        }}
        className="in-chart relative outline-none focus-visible:rounded-control focus-visible:shadow-(--focus)"
        style={{ height: HEIGHT }}
      >
        {onSelect ? (
          <span id={hintId} className="sr-only">
            Use Left and Right arrow keys to inspect points, Enter or Space to
            select or clear a point.
          </span>
        ) : null}
        {width > 0 ? (
          <svg
            width={width}
            height={HEIGHT}
            aria-hidden
            className="block overflow-visible"
          >
            {domain.ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={GUTTER.left}
                  x2={GUTTER.left + plotW}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke="currentColor"
                  strokeOpacity={tick === 0 ? 0.22 : 0.08}
                />
                <text
                  x={GUTTER.left - 8}
                  y={y(tick)}
                  dy="0.32em"
                  textAnchor="end"
                  fill="currentColor"
                >
                  {axisLabel(tick, node.format)}
                </text>
              </g>
            ))}
            {bars
              ? values.map((row, index) => {
                  let up = 0;
                  let down = 0;
                  const dim = highlight !== null && highlight !== index;
                  return (
                    <g
                      key={index}
                      opacity={dim ? 0.4 : 1}
                      style={{ transition: "opacity 120ms" }}
                    >
                      <rect
                        x={x(index) - band / 2}
                        y={GUTTER.top}
                        width={band}
                        height={plotH}
                        fill="transparent"
                        className={onSelect ? "cursor-pointer" : undefined}
                        onPointerEnter={() => hoverIndex(index)}
                        onClick={() => pickIndex(index)}
                      />
                      {row.map((value, at) => {
                        if (value === null || value === 0) return null;
                        if (stacked) {
                          const base = value > 0 ? up : down;
                          const next = base + value;
                          if (value > 0) up = next;
                          else down = next;
                          const last =
                            value > 0
                              ? row
                                  .slice(at + 1)
                                  .every((later) => (later ?? 0) <= 0)
                              : row
                                  .slice(at + 1)
                                  .every((later) => (later ?? 0) >= 0);
                          // A 2px gap in the surface colour between stacked parts.
                          const gap = last ? 0 : value > 0 ? 2 : -2;
                          return (
                            <path
                              key={at}
                              d={barPath(
                                x(index) - barW / 2,
                                barW,
                                y(base),
                                y(next) + gap,
                                last,
                              )}
                              fill={SERIES[at]}
                              pointerEvents="none"
                            />
                          );
                        }
                        const left = x(index) - groupW / 2 + at * (barW + 2);
                        return (
                          <path
                            key={at}
                            d={barPath(left, barW, y(0), y(value), true)}
                            fill={SERIES[at]}
                            pointerEvents="none"
                          />
                        );
                      })}
                    </g>
                  );
                })
              : series.map((item, at) => {
                  const points = values.map((row, index) =>
                    row[at] === null
                      ? null
                      : ([x(index), y(row[at] as number)] as const),
                  );
                  const segments: string[] = [];
                  let run = "";
                  for (const point of points) {
                    if (!point) {
                      if (run) segments.push(run);
                      run = "";
                    } else run += `${run ? "L" : "M"}${point[0]},${point[1]}`;
                  }
                  if (run) segments.push(run);
                  const lastIndex = points.findLastIndex(
                    (point) => point !== null,
                  );
                  return (
                    <g key={item.key} pointerEvents="none">
                      {node.kind === "area"
                        ? segments.map((segment, index) => {
                            const xs = [
                              ...segment.matchAll(/[ML]([\d.]+),/g),
                            ].map((match) => Number(match[1]));
                            return (
                              <path
                                key={index}
                                d={`${segment}L${xs[xs.length - 1]},${y(Math.max(domain.low, 0))}L${xs[0]},${y(Math.max(domain.low, 0))}Z`}
                                fill={SERIES[at]}
                                fillOpacity={0.1}
                              />
                            );
                          })
                        : null}
                      {segments.map((segment, index) => (
                        <path
                          key={index}
                          d={segment}
                          fill="none"
                          stroke={SERIES[at]}
                          strokeWidth={2}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      ))}
                      {lastIndex >= 0 && points[lastIndex] ? (
                        <circle
                          cx={points[lastIndex][0]}
                          cy={points[lastIndex][1]}
                          r={4}
                          fill={SERIES[at]}
                          stroke="var(--bg-surface)"
                          strokeWidth={2}
                        />
                      ) : null}
                      {highlight !== null && points[highlight] ? (
                        <circle
                          cx={points[highlight][0]}
                          cy={points[highlight][1]}
                          r={4}
                          fill={SERIES[at]}
                          stroke="var(--bg-surface)"
                          strokeWidth={2}
                        />
                      ) : null}
                    </g>
                  );
                })}
            {!bars
              ? labels.map((_, index) => (
                  <rect
                    key={index}
                    x={
                      x(index) -
                      Math.max(band, plotW / Math.max(1, count - 1)) / 2
                    }
                    y={GUTTER.top}
                    width={Math.max(band, plotW / Math.max(1, count - 1))}
                    height={plotH}
                    fill="transparent"
                    className={onSelect ? "cursor-pointer" : undefined}
                    onPointerEnter={() => hoverIndex(index)}
                    onClick={() => pickIndex(index)}
                  />
                ))
              : null}
            {!bars && highlight !== null ? (
              <line
                x1={x(highlight)}
                x2={x(highlight)}
                y1={GUTTER.top}
                y2={GUTTER.top + plotH}
                stroke="currentColor"
                strokeOpacity={0.25}
                pointerEvents="none"
              />
            ) : null}
            {labels.map((label, index) =>
              (index % every === 0 && count - 1 - index >= every) ||
              index === count - 1 ? (
                <text
                  key={`${label}-${index}`}
                  x={x(index)}
                  y={HEIGHT - 6}
                  textAnchor={
                    !bars && index === 0
                      ? "start"
                      : !bars && index === count - 1
                        ? "end"
                        : "middle"
                  }
                  fill={
                    highlight === index ? "var(--text-2)" : "currentColor"
                  }
                >
                  {label.length > 12 ? `${label.slice(0, 11)}…` : label}
                </text>
              ) : null,
            )}
          </svg>
        ) : null}
        <div aria-live="polite" className="sr-only">
          {liveText}
        </div>
        {current && active !== null ? (
          <div
            className="in-pop pointer-events-none absolute z-10 flex min-w-[130px] flex-col gap-1 px-2.5 py-2 text-micro"
            style={{
              left: Math.min(Math.max(x(active), 80), width - 80),
              top: GUTTER.top,
              transform: "translate(-50%, -100%)",
            }}
          >
            <span className="text-(--text-3)">{current.label}</span>
            {series.map((item, at) => (
              <span key={item.key} className="flex items-center gap-1.5">
                <span
                  className="size-1.5 shrink-0 rounded-mark"
                  style={{ background: SERIES[at] }}
                />
                <span className="min-w-0 flex-1 truncate text-(--text-2)">
                  {item.label ?? item.key}
                </span>
                <span className="in-num text-(--text)">
                  {current.values[at] === null
                    ? "–"
                    : formatValue(current.values[at], node.format || "number")}
                </span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {series.length > 1 ? (
        <Legend
          items={series.map((item, at) => ({
            label: item.label ?? item.key,
            color: SERIES[at],
          }))}
        />
      ) : null}
    </div>
  );
}

function DonutChart({
  node,
  selected,
  onSelect,
}: { node: ChartNode } & ChartSelectProps) {
  const [active, setActive] = useState<number | null>(null);
  const key = node.series[0].key;
  const slices = useMemo(() => {
    const all = node.data
      .map((row) => ({
        label: String(row[node.x] ?? ""),
        value: Math.max(0, num(row[key]) ?? 0),
      }))
      .filter((slice) => slice.value > 0)
      .sort((a, b) => b.value - a.value);
    const kept =
      all.length > SERIES.length ? all.slice(0, SERIES.length - 1) : all;
    const rest = all
      .slice(kept.length)
      .reduce((sum, slice) => sum + slice.value, 0);
    return [
      ...kept.map((slice, index) => ({ ...slice, color: SERIES[index] })),
      ...(rest > 0 ? [{ label: "Other", value: rest, color: OTHER }] : []),
    ];
  }, [node.data, node.x, key]);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0) || 1;
  const size = 148;
  const radius = 60;
  const thickness = 16;
  let angle = -Math.PI / 2;
  const arcs = slices.map((slice) => {
    const sweep = (slice.value / total) * Math.PI * 2;
    const start = angle;
    angle += sweep;
    const pad = slices.length > 1 ? Math.min(0.03, sweep / 4) : 0;
    const a = start + pad;
    const b = angle - pad;
    const point = (t: number, r: number) => [
      size / 2 + r * Math.cos(t),
      size / 2 + r * Math.sin(t),
    ];
    const large = b - a > Math.PI ? 1 : 0;
    const [x1, y1] = point(a, radius);
    const [x2, y2] = point(b, radius);
    const d =
      slices.length === 1
        ? `M${size / 2},${size / 2 - radius}a${radius},${radius} 0 1,1 -0.01,0`
        : `M${x1},${y1}A${radius},${radius} 0 ${large},1 ${x2},${y2}`;
    return { ...slice, d };
  });
  const selectedIndex = selected
    ? slices.findIndex((slice) => slice.label === selected)
    : -1;
  const highlight = active ?? (selectedIndex >= 0 ? selectedIndex : null);
  const shown = highlight === null ? null : slices[highlight];
  const pickSlice = (label: string) =>
    onSelect?.(selected === label ? null : label);
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div
        role="figure"
        aria-label={node.title ?? "Donut chart"}
        className="relative shrink-0"
        style={{ width: size, height: size }}
        onPointerLeave={() => setActive(null)}
      >
        <svg width={size} height={size} aria-hidden>
          {arcs.map((arc, index) => (
            <path
              key={arc.label}
              d={arc.d}
              fill="none"
              stroke={arc.color}
              strokeWidth={thickness}
              opacity={highlight !== null && highlight !== index ? 0.4 : 1}
              className={onSelect ? "cursor-pointer" : undefined}
              onPointerEnter={() => setActive(index)}
              onClick={() => pickSlice(arc.label)}
              style={{ transition: "opacity 120ms" }}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="in-num text-h3 text-(--text)">
            {formatValue(shown ? shown.value : total, node.format || "number")}
          </span>
          <span className="max-w-[90px] truncate text-micro text-(--text-3)">
            {shown ? shown.label : "Total"}
          </span>
        </div>
      </div>
      <div className="flex min-w-[160px] flex-1 flex-col gap-1">
        {slices.map((slice, index) => {
          const isSelected = Boolean(selected && slice.label === selected);
          const rowContent = (
            <>
              <span
                className="size-2 shrink-0 rounded-mark"
                style={{ background: slice.color }}
              />
              <span className="min-w-0 flex-1 truncate text-left text-(--text-2)">
                {slice.label}
              </span>
              <span className="in-num text-(--text)">
                {formatValue(slice.value, node.format || "number")}
              </span>
              <span className="in-num w-10 text-right text-(--text-3)">
                {Math.round((slice.value / total) * 100)}%
              </span>
            </>
          );
          const rowClass = cn(
            "flex w-full items-center gap-2 rounded-control px-1.5 py-0.5 text-small",
            isSelected
              ? "bg-(--accent-soft) shadow-[inset_0_0_0_1px_var(--accent-line)]"
              : highlight === index && "bg-(--bg-hover)",
          );
          return onSelect ? (
            <button
              key={slice.label}
              type="button"
              aria-pressed={isSelected}
              onPointerEnter={() => setActive(index)}
              onPointerLeave={() => setActive(null)}
              onClick={() => pickSlice(slice.label)}
              className={cn(
                rowClass,
                "cursor-pointer outline-none focus-visible:shadow-(--focus)",
              )}
            >
              {rowContent}
            </button>
          ) : (
            <div
              key={slice.label}
              onPointerEnter={() => setActive(index)}
              onPointerLeave={() => setActive(null)}
              className={rowClass}
            >
              {rowContent}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function UiChart({
  node,
  selected,
  onSelect,
}: { node: ChartNode } & ChartSelectProps) {
  if (node.kind === "donut") {
    return <DonutChart node={node} selected={selected} onSelect={onSelect} />;
  }
  if (node.kind === "horizontal-bar") {
    return (
      <HorizontalBarChart node={node} selected={selected} onSelect={onSelect} />
    );
  }
  return <CartesianChart node={node} selected={selected} onSelect={onSelect} />;
}
