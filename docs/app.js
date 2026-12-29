// The small demo. It follows the same rules as the real service, but holds nothing and sends nothing.
const $ = (id) => document.getElementById(id);
const asked = $("asked").textContent;
let state = "waiting";

const STATES = {
  waiting: ["Waiting for you", "wait"], approved: ["✓ Approved, once", "good"], used: ["✓ Sent", "good"],
  refused: ["✕ Refused", "bad"], cancelled: ["✕ Cancelled: the conversation changed", "bad"],
};

function set(next) {
  state = next;
  [$("state").textContent, $("state").className] = [STATES[next][0], `pill ${STATES[next][1]}`];
  $("approve").disabled = $("refuse").disabled = next !== "waiting";
}

function say(text, tone) {
  const line = document.createElement("li");
  line.textContent = text;
  line.className = `${tone} new`;
  $("log").append(line);
  while ($("log").children.length > 1) $("log").firstChild.remove();
}

function send() {
  if (state === "waiting") return say("✕ Not sent. Nobody has approved it yet.", "bad");
  if (state === "refused") return say("✕ Not sent. The person said no.", "bad");
  if (state === "cancelled") return say("✕ Not sent. Priya wrote back, so the approval is gone.", "bad");
  if (state === "used") return say("✕ Not sent again. The approval was used.", "bad");
  if ($("draft").value !== asked) return say("✕ Not sent. This isn't the text that was approved.", "bad");
  set("used");
  say("✓ Sent. The approval is used up now.", "good");
}

$("send").addEventListener("click", send);
$("approve").addEventListener("click", () => { set("approved"); say("You approved the text. The real page asks for your passkey here.", "good"); });
$("refuse").addEventListener("click", () => { set("refused"); say("You refused. The agent gets your reason.", "bad"); });
$("reply").addEventListener("click", () => {
  if (state === "approved") set("cancelled");
  say(state === "cancelled" ? "Priya wrote back. The approval is cancelled." : "Priya wrote back.", "");
});
$("reset").addEventListener("click", () => {
  $("draft").value = asked;
  $("log").replaceChildren();
  set("waiting");
  say("Waiting again.", "");
});
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("commands").textContent);
    $("copy").textContent = $("copied").textContent = "Copied";
  } catch {
    getSelection().selectAllChildren($("commands"));
    $("copy").textContent = $("copied").textContent = "Selected";
  }
  setTimeout(() => { $("copy").textContent = "Copy"; $("copied").textContent = ""; }, 2000);
});
