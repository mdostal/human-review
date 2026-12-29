import type { Entry } from "./engine.ts";
import { everyText } from "./content.ts";
import { invalid } from "./errors.ts";
import type { Votum, VotumPast } from "./votum.ts";

const PAGE = 50;

/** Where the next page starts: the last one shown of each kind, and the page of Votum's own history that held it. */
type Place = { own?: string; votum?: string; page?: string; event?: number; without?: string };
/** A settings change, an app or channel added or removed, a stop or a resume. Without tokens or proofs. */
export type EventRow = { seq: number; at: number; type: string; by?: string; app?: string; channel?: string; person?: string; changes?: Change[]; requests?: number; problem?: string };
export type Change = { what: string; before?: string; after?: string };
type Row = { own: Entry } | { votum: VotumPast } | { event: EventRow };
export type Wanted = {
  search: string; state: string; before: string | null;
  person?: string; channel?: string; proof?: string; app?: string; kind?: string;
  /** Milliseconds, both ends included. */
  from?: number; to?: number;
  neverUsed?: boolean;
  /** Settings, apps, channels and stops between the requests. */
  events?: boolean;
};

/** The page, or the channel an answer came through. */
export const PAGE_CHANNEL = "page";
/** What proved an answer on the page. */
export const PASSKEY = "passkey";
/** One press in a browser signed in with the passkey. */
export const PRESS = "signed-in";
/** How an answer was proved. An answer from before this was kept came on the page, with a passkey. */
export const proofOf = ({ via, press }: { via?: { method: string }; press?: boolean }) => via?.method ?? (press ? PRESS : PASSKEY);
/** The "proof" of a decision that no person made. */
export const AUTOMATIC = "automatic";

const textOf = (row: Row, appName: (id: string) => string) =>
  everyText("own" in row ? [row.own.request, row.own.answers, appName(row.own.request.app)]
    : "votum" in row ? [row.votum.request, row.votum.decision, "Votum"]
    : [row.event]).join("\n").toLowerCase();

const within = (at: number, wanted: Wanted) => (wanted.from === undefined || at >= wanted.from) && (wanted.to === undefined || at <= wanted.to);

/** Whether a row passes every filter but the search. */
function passes(row: Row, wanted: Wanted, appName: (id: string) => string): boolean {
  if ("event" in row) {
    const { event } = row;
    // Events have no kind, state, proof or use, so any of those filters leaves them out.
    return !!wanted.events && !wanted.kind && !wanted.state && !wanted.proof && !wanted.neverUsed && within(event.at, wanted)
      && (!wanted.person || event.by === wanted.person || event.person === wanted.person)
      && (!wanted.app || event.app === wanted.app || event.by === `app ${wanted.app}`)
      && (!wanted.channel || event.channel === wanted.channel || event.by === `channel ${wanted.channel}`);
  }
  if ("votum" in row) {
    const { request, state, decision, usedAt } = row.votum;
    // An answer to Votum is always given on this page, with a passkey.
    return within(Date.parse(request.createdAt), wanted) && (!wanted.state || state === wanted.state)
      && (!wanted.app || wanted.app === "Votum") && (!wanted.kind || request.subject?.action === wanted.kind)
      && (!wanted.person || decision?.person === wanted.person)
      && (!wanted.channel || (!!decision && wanted.channel === PAGE_CHANNEL)) && (!wanted.proof || (!!decision && wanted.proof === PASSKEY))
      && (!wanted.neverUsed || (decision?.choice === "approve" && usedAt === undefined));
  }
  const { request, state, answers, automatic, expiresAt, usedAt, usedBy } = row.own;
  return within(request.createdAt, wanted) && (!wanted.state || state === wanted.state)
    && (!wanted.app || appName(request.app) === wanted.app || usedBy === wanted.app) && (!wanted.kind || request.kind === wanted.kind)
    && (!wanted.person || answers.some(({ person }) => person === wanted.person))
    && (!wanted.channel || answers.some(({ via }) => (via?.channel ?? PAGE_CHANNEL) === wanted.channel))
    && (!wanted.proof || (wanted.proof === AUTOMATIC ? !!automatic : answers.some((answer) => proofOf(answer) === wanted.proof)))
    // Only an approval sets when it runs out.
    && (!wanted.neverUsed || (expiresAt !== undefined && usedAt === undefined));
}

/** Votum's items are read only if some of them can pass. */
const votumCanPass = (wanted: Wanted) => (!wanted.app || wanted.app === "Votum") && (!wanted.channel || wanted.channel === PAGE_CHANNEL)
  && (!wanted.proof || wanted.proof === PASSKEY);

/** Human Review's own requests and Votum's, newest first. If Votum fails, its items are left out and `problem` says so. */
export async function historyPage(entries: Entry[], votum: Votum | undefined, person: string, owner: string, wanted: Wanted, appName: (id: string) => string, events: EventRow[] = []) {
  const place = readPlace(wanted.before);
  const words = wanted.search.trim().toLowerCase();
  const rows: Row[] = [];
  let problem = place.without;
  let votumStoppedAt: number | undefined;

  const own = [...entries].reverse();
  let ownNext = place.own ? own.findIndex((entry) => entry.request.requestId === place.own) + 1 : 0;
  // Newest first, and only when asked for. Everyone who can sign in sees the settings, so everyone sees them here.
  const others = wanted.events ? [...events].sort((a, b) => b.seq - a.seq) : [];
  let eventNext = place.event ? others.findIndex(({ seq }) => seq === place.event) + 1 : 0;

  // Votum's part is read page by page, only as far as needed.
  let items: VotumPast[] = [];
  let itemNext = 0;
  let next: string | null = place.page ?? null;
  let more = !!votum && !problem && votumCanPass(wanted);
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
    const event = others[eventNext];
    const theirs = await peek();
    // The newest of the three. On a tie Human Review's own goes first, then the event, then Votum's.
    const choices: [Row, number][] = [];
    if (mine) choices.push([{ own: mine }, mine.request.createdAt]);
    if (event) choices.push([{ event }, event.at]);
    if (theirs) choices.push([{ votum: theirs }, Date.parse(theirs.request.createdAt) || Infinity]);
    if (!choices.length) break;
    const [row] = choices.reduce((best, choice) => (choice[1] > best[1] ? choice : best));
    const found = passes(row, wanted, appName) && (!words || textOf(row, appName).includes(words));
    // One more than a page shows whether there is another.
    if (found && rows.length === PAGE) return { rows, problem, votumStoppedAt, next: writePlace({ ...place, without: problem }) };
    if (found) rows.push(row);
    if ("own" in row) {
      place.own = row.own.request.requestId;
      ownNext += 1;
    } else if ("event" in row) {
      place.event = row.event.seq;
      eventNext += 1;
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
    const { own, votum, page, event, without } = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    if ([own, votum, page, without].every((part) => part === undefined || typeof part === "string") && (event === undefined || Number.isInteger(event))) {
      return { own, votum, page, event, without };
    }
  } catch {}
  throw invalid("This page of the history doesn't exist.");
}
