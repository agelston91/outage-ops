// The list under the map: the map's text alternative. Newest first, 100 a page. Rows are built as DOM text,
// never as HTML, and rowCells() is shared with the page build, which writes the first page into the HTML.
import type { IncidentProps } from "@oo/pipeline/build/types";
import { CAUSE_LABELS } from "../lib/causes.ts";
import { formatCount, formatShortDate } from "../lib/format.ts";
import { href } from "../lib/url.ts";
import type { IncidentFeature } from "../map/data.ts";
import type { Labels } from "../map/popup.ts";

export const PAGE_SIZE = 100;

export type RowCells = { id: string; date: string; dateText: string; title: string; href: string; place: string; cause: string; customers: string };

/** The text of one row. Customers: a number, "Not reported" (null) or "Not checked" (absent). */
export function rowCells(p: IncidentProps, labels: Partial<Labels> = {}, base?: string): RowCells {
  const cause = CAUSE_LABELS[p.cause];
  const agent = p.agent ? (labels.agents?.[p.agent] ?? p.agent.replaceAll("_", " ")) : undefined;
  return {
    id: p.id,
    date: p.date,
    dateText: formatShortDate(p.date),
    title: p.title,
    href: href(`incident/${p.id}/`, base),
    place: p.place,
    cause: agent ? `${cause}: ${agent}` : cause,
    customers: p.customers === undefined ? "Not checked" : p.customers === null ? "Not reported" : formatCount(p.customers),
  };
}

/** Newest first; ties by id, newest id first, so the order never depends on file order. */
export const newestFirst = (a: IncidentProps, b: IncidentProps) =>
  a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;

export class IncidentList {
  private readonly body: HTMLTableSectionElement;
  private readonly status: HTMLElement;
  private readonly newer: HTMLButtonElement;
  private readonly older: HTMLButtonElement;
  private readonly labels: Partial<Labels>;
  private items: IncidentProps[] = [];
  private page = 0;

  constructor(root: HTMLElement, labels: Partial<Labels>) {
    const find = <T extends Element>(selector: string) => {
      const el = root.querySelector<T>(selector);
      if (!el) throw new Error(`The incident list has no ${selector}`);
      return el;
    };
    this.body = find<HTMLTableSectionElement>("tbody");
    this.status = find<HTMLElement>("[data-list-status]");
    this.newer = find<HTMLButtonElement>("[data-list-newer]");
    this.older = find<HTMLButtonElement>("[data-list-older]");
    this.labels = labels;
    this.newer.addEventListener("click", () => this.turn(-1));
    this.older.addEventListener("click", () => this.turn(1));
  }

  show(features: IncidentFeature[]): void {
    this.items = features.map((f) => f.properties).sort(newestFirst);
    this.page = 0;
    this.render();
  }

  /** Takes over the first page the build wrote into the HTML, without redrawing it (the same rows, already there). */
  adopt(features: IncidentFeature[]): void {
    this.items = features.map((f) => f.properties).sort(newestFirst);
    this.page = 0;
    this.newer.disabled = true;
    this.older.disabled = this.pages() <= 1;
  }

  private turn(by: number): void {
    this.page = Math.min(Math.max(0, this.page + by), this.pages() - 1);
    this.render();
    this.body.closest("table")?.scrollIntoView({ block: "start" });
  }

  private pages(): number {
    return Math.max(1, Math.ceil(this.items.length / PAGE_SIZE));
  }

  private render(): void {
    const start = this.page * PAGE_SIZE;
    const rows = this.items.slice(start, start + PAGE_SIZE).map((p) => this.row(rowCells(p, this.labels)));
    this.body.replaceChildren(...rows);
    const total = this.items.length;
    this.status.textContent =
      total === 0
        ? "No outages match these filters."
        : `Showing ${formatCount(start + 1)} to ${formatCount(start + rows.length)} of ${formatCount(total)}`;
    this.newer.disabled = this.page === 0;
    this.older.disabled = this.page >= this.pages() - 1;
  }

  private row(c: RowCells): HTMLTableRowElement {
    const tr = document.createElement("tr");
    const cell = (text: string, className?: string) => {
      const td = document.createElement("td");
      td.textContent = text;
      if (className) td.className = className;
      return td;
    };
    const date = document.createElement("td");
    const time = document.createElement("time");
    time.dateTime = c.date;
    time.textContent = c.dateText;
    date.append(time);
    const title = document.createElement("td");
    const link = document.createElement("a");
    link.href = c.href;
    link.textContent = c.title;
    title.append(link);
    tr.append(date, title, cell(c.place), cell(c.cause), cell(c.customers, "count"));
    return tr;
  }
}
