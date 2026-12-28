import type { Entry } from "./engine.ts";
import { everyText } from "./content.ts";
import { invalid } from "./errors.ts";
import type { Votum, VotumPast } from "./votum.ts";

const PAGE = 50;

/** Where the next page starts: the last one shown of each kind, and the page of Votum's own history that held it. */
type Place = { own?: string; votum?: string; page?: string; without?: string };
type Row = { own: Entry } | { votum: VotumPast };
export type Wanted = { search: string; state: string; before: string | null };

const textOf = (row: Row, appName: (id: string) => string) =>
  everyText("own" in row ? [row.own.request, row.own.answers, appName(row.own.request.app)] : [row.votum.request, row.votum.decision, "Votum"]).join("\n").toLowerCase();

/** Human Review's own requests and Votum's, newest first. If Votum fails, its items are left out and `problem` says so. */
export async function historyPage(entries: Entry[], votum: Votum | undefined, person: string, owner: string, wanted: Wanted, appName: (id: string) => string) {
  const place = readPlace(wanted.before);
  const words = wanted.search.trim().toLowerCase();
  const rows: Row[] = [];
  let problem = place.without;
  let votumStoppedAt: number | undefined;

  const own = [...entries].reverse();
  let ownNext = place.own ? own.findIndex((entry) => entry.request.requestId === place.own) + 1 : 0;

  // Votum's part is read page by page, only as far as needed.
  let items: VotumPast[] = [];
  let itemNext = 0;
  let next: string | null = place.page ?? null;
  let more = !!votum && !problem;
  let skipping = place.votum;
  let loaded: string | undefined;
  const peek = async (): Promise<VotumPast | undefined> => {
    while (more || itemNext < items.length) {
      if (itemNext === items.length) {
        try {
          loaded = next ?? undefined;
          const answer = await votum!.history(loaded);
          votumStoppedAt = answer.stoppedAt;
          [items, itemNext, next, more] = [answer.items, 0, answer.next, answer.next !== null && answer.next !== loaded];
        } catch (error: any) {
          [problem, more] = [error.message, false];
        }
        continue;
      }
      const item = items[itemNext];
      if (skipping) {
        if (item.requestHash === skipping) skipping = undefined;
      } else if (person === owner || item.request.person === person) return item;
      itemNext += 1;
    }
    if (skipping) [problem, skipping] = ["Its history changed meanwhile. Load the page again.", undefined];
  };

  while (rows.length <= PAGE) {
    const mine = own[ownNext];
    const theirs = await peek();
    if (!mine && !theirs) break;
    const row: Row = theirs && (!mine || (Date.parse(theirs.request.createdAt) || Infinity) > mine.request.createdAt) ? { votum: theirs } : { own: mine };
    const state = "own" in row ? row.own.state : row.votum.state;
    const found = (!wanted.state || state === wanted.state) && (!words || textOf(row, appName).includes(words));
    // One more than a page shows whether there is another.
    if (found && rows.length === PAGE) return { rows, problem, votumStoppedAt, next: writePlace({ ...place, without: problem }) };
    if (found) rows.push(row);
    if ("own" in row) {
      place.own = row.own.request.requestId;
      ownNext += 1;
    } else {
      place.votum = row.votum.requestHash;
      place.page = loaded;
      itemNext += 1;
    }
  }
  return { rows, problem, votumStoppedAt, next: null };
}

export async function findPast(votum: Votum, requestHash: string): Promise<VotumPast | undefined> {
  let before: string | null = null;
  do {
    const page = await votum.history(before ?? undefined);
    const found = page.items.find((item) => item.requestHash === requestHash);
    if (found) return found;
    if (page.next === before) return;
    before = page.next;
  } while (before !== null);
}

const writePlace = (place: Place) => Buffer.from(JSON.stringify(place)).toString("base64url");
function readPlace(text: string | null): Place {
  if (!text) return {};
  try {
    const { own, votum, page, without } = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    if ([own, votum, page, without].every((part) => part === undefined || typeof part === "string")) return { own, votum, page, without };
  } catch {}
  throw invalid("This page of the history doesn't exist.");
}
