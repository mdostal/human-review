"""Asks a person to approve a payment, and pays only what they approved. Python 3.9+, standard library only.

    HUMAN_REVIEW_TOKEN=hr_... python3 ask.py

The app must be allowed to ask for invoice.pay. HUMAN_REVIEW_URL defaults to http://127.0.0.1:7806.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

URL = os.environ.get("HUMAN_REVIEW_URL", "http://127.0.0.1:7806").rstrip("/")
TOKEN = os.environ["HUMAN_REVIEW_TOKEN"]


class NotApproved(Exception):
    """Every answer but a yes. If you catch it, don't send."""


def call(method, path, body=None):
    request = urllib.request.Request(URL + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                     headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=75) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        problem = json.load(error).get("error", {})
        raise NotApproved(f"{problem.get('code')}: {problem.get('message')}") from None
    except OSError:
        raise NotApproved("unreachable: Human Review can't be reached, so nothing may be sent.") from None


def wait(request_id, seconds=3600):
    """Waits for the answer and follows edits. "pending" means the time ran out."""
    until = time.time() + seconds
    while True:
        status = call("GET", f"/v1/requests/{request_id}?wait={max(0, min(25, int(until - time.time())))}")
        if status["state"] == "replaced":
            request_id = status["replacedBy"]
        elif status["state"] != "pending" or time.time() >= until:
            return status


def pay(fields):
    print("Paying:", json.dumps(fields))


def main():
    invoice = {"type": "fields", "title": "Pay invoice 2026-114", "fields": [
        {"label": "Pay to", "value": "Green Grocer Ltd"},
        {"label": "Amount", "value": "EUR 1,240.00"},
        {"label": "IBAN", "value": "DE89 3704 0044 0532 0130 00", "format": "code"},
    ]}
    asked = call("POST", "/v1/requests", {"kind": "invoice.pay", "key": "invoice-2026-114", "content": invoice,
                                          "why": "The invoice is due on Friday and the goods have arrived."})
    print("Asked:", asked["requestId"], file=sys.stderr)
    status = wait(asked["requestId"], int(os.environ.get("HUMAN_REVIEW_TIMEOUT", "3600")))
    if status["state"] != "approved":
        raise NotApproved(f"{status['state']}: {status.get('reason', 'not approved')}")
    path = f"/v1/requests/{status['requestId']}"
    used = call("POST", f"{path}/use", {"requestHash": status["requestHash"]})
    try:
        pay({field["label"]: field["value"] for field in used["content"]["fields"]})  # The approved fields, not your draft.
    except Exception:
        call("POST", f"{path}/result", {"outcome": "unknown"})  # It may have gone out: never pay twice.
        raise
    call("POST", f"{path}/result", {"outcome": "sent"})


if __name__ == "__main__":
    try:
        main()
    except NotApproved as refusal:
        sys.exit(f"Not paid. {refusal}")
