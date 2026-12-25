import { createHash } from "node:crypto";
import { HumanReview } from "../src/client.ts";
import type { Ask, Message } from "../src/content.ts";

/** What your app needs from its mail or chat service. */
export type Mailbox = {
  conversationWith(person: string): Promise<{ id: string; messages: { id: string; from: string; at: string; text: string; mine: boolean }[] } | null>;
  send(message: Message): Promise<void>;
};
export type Draft = Pick<Ask, "why" | "contactType"> & { channel: string; account: string; to: string; subject?: string; body: string; offer?: boolean };

/** A whole sending app: it reads the conversation, asks, waits, reads again and sends what was approved. */
export class SendingApp {
  #review: HumanReview;
  #mailbox: Mailbox;

  constructor(review: HumanReview, mailbox: Mailbox) {
    this.#review = review;
    this.#mailbox = mailbox;
  }

  async #conversation(person: string) {
    const found = await this.#mailbox.conversationWith(person);
    if (!found) return null;
    const state = createHash("sha256").update(found.messages.map((message) => message.id).join("\n")).digest("hex");
    return { id: found.id, state, unanswered: found.messages.at(-1)?.mine === true, messages: found.messages.slice(-20).map(({ id, ...shown }) => shown) };
  }

  async ask({ why, contactType, offer, to, ...message }: Draft) {
    const thread = await this.#conversation(to);
    return this.#review.ask({
      kind: "message.send", why, contactType, offer, content: { type: "message", ...message, to: [to] },
      ...(thread ? { thread } : { newConversation: true }),
    });
  }

  /** Returns true if it was sent. */
  async sendWhenApproved(requestId: string, to: string, timeoutSeconds?: number): Promise<boolean> {
    const status = await this.#review.wait(requestId, timeoutSeconds);
    if (status.state !== "approved") return false;
    // A conversation that began meanwhile counts as changed too.
    await this.#review.sendOnce(status, async () => (await this.#conversation(to))?.state ?? "none", (content) => this.#mailbox.send(content as Message));
    return true;
  }
}
