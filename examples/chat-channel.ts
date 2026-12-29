import { type Carried, HumanReviewChannel, NotApproved } from "../src/client.ts";

/** What a channel needs from its chat service. A made-up one; a real channel such as Cardea has its own. */
export type Chat = {
  say(person: string, text: string): Promise<void>;
  /** Asks and resolves with what the person wrote back. */
  ask(person: string, question: string): Promise<string>;
};
/** What the channel needs from its verifier: a proof for one payload hash, from what the person entered. */
export type Prover = { issue(input: { payloadHash: string; person: string; code: string }): Promise<object> };

/**
 * A made-up chat channel. It shows the whole path: get a request, show all of it, take the answer, have the verifier
 * prove the person for exactly that answer, and send both. The tests run it.
 */
export class ChatChannel {
  #review: HumanReviewChannel;
  #chat: Chat;
  #prover: Prover;
  /** The version of the last list, so that the next round waits for something new. */
  #seen?: string;

  constructor(review: HumanReviewChannel, chat: Chat, prover: Prover) {
    this.#review = review;
    this.#chat = chat;
    this.#prover = prover;
  }

  /** Carries every waiting request to everyone who may answer it. Resolves with what each answer came to. */
  async round(waitSeconds = 0): Promise<string[]> {
    const { stopped, requests, version } = await this.#review.requests(waitSeconds, this.#seen);
    this.#seen = version;
    if (stopped) return ["stopped"];
    const outcomes: string[] = [];
    for (const request of requests) {
      for (const person of request.people) {
        outcomes.push(await this.carry(request, person));
        // After a stop nobody else is asked anything.
        if (outcomes.at(-1) === "stopped") return outcomes;
      }
    }
    return outcomes;
  }

  /** Resolves with the state that was recorded, or with the refusal's code. */
  async carry(request: Carried, person: string): Promise<string> {
    if (!request.fits) {
      await this.#chat.say(person, `A request is too long for this chat. Answer it here: ${request.pageUrl}`);
      return "too-long";
    }
    // All of it, as it is. Shortening it would mean approving something the person didn't see.
    await this.#chat.say(person, request.text);
    const said = (await this.#chat.ask(person, "Approve or reject?")).trim().toLowerCase();
    if (said === "stop") {
      await this.#review.stop();
      await this.#chat.say(person, "Everything is stopped. Only the owner can resume, on the page.");
      return "stopped";
    }
    if (said !== "approve" && said !== "reject") return "no-answer";
    const choice: "approve" | "reject" = said;
    const reason = choice === "reject" ? await this.#chat.ask(person, "Why?") : undefined;
    const acknowledged: string[] = [];
    if (choice === "approve") {
      for (const warning of request.mustAccept) {
        if ((await this.#chat.ask(person, `Approve although of this warning: ${warning}? Yes or no.`)).trim().toLowerCase() !== "yes") return "warning-not-accepted";
        acknowledged.push(warning);
      }
    }
    try {
      const challenge = await this.#review.challenge(request, { person, choice, reason, acknowledged });
      // The code goes to the verifier only, never to Human Review.
      const code = await this.#chat.ask(person, "Your code, to prove that it's you:");
      const proof = await this.#prover.issue({ payloadHash: challenge.payloadHash, person, code }).catch(() => ({ refused: true }));
      const { state } = await this.#review.answer(request.requestId, challenge, proof);
      await this.#chat.say(person, `Recorded: ${state}.`);
      return state;
    } catch (error) {
      if (!(error instanceof NotApproved)) throw error;
      const where = error.pageUrl ? ` Answer here instead: ${error.pageUrl}` : "";
      await this.#chat.say(person, error.code === "answered-elsewhere" ? "Someone answered first, so your answer didn't count." : `${error.message}${where}`);
      return error.code;
    }
  }
}
