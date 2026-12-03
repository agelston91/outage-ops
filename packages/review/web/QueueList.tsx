// The queue down the side: one row per candidate, the current one marked as such, flagged and marked rows shown.
import { useEffect, useRef } from "react";
import type { QueueItem } from "@oo/schema";

type Props = { items: QueueItem[]; index: number; marked: { has(qid: string): boolean }; onPick: (index: number) => void };

export function QueueList({ items, index, marked, onPick }: Props) {
  const current = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return (
    <nav className="list" aria-label="Queue">
      <ol>
        {items.map((q, i) => (
          <li key={q.qid}>
            <button
              type="button"
              ref={i === index ? current : undefined}
              aria-current={i === index ? "true" : undefined}
              className={[i === index ? "current" : "", marked.has(q.qid) ? "is-marked" : ""].join(" ").trim()}
              onClick={() => onPick(i)}
            >
              <span className="row-marks" aria-hidden="true">
                {marked.has(q.qid) ? "✓" : ""}
                {q.flags.length ? "!" : ""}
              </span>
              <span className="row-title">{q.articles[0]?.title}</span>
              <span className="sr-only">
                {marked.has(q.qid) ? ", marked" : ""}
                {q.flags.length ? `, flagged: ${q.flags.join(", ")}` : ""}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
