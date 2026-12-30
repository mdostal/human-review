# Easy setup · design brief

PANT-4153, [the plan](../../planning/pant-4153.md). A flow of nine screens, as one sheet: `screens.html`, rendered to `v1.png`. Frame0 is not installed, so the layouts are HTML made with the page's own `tokens.css` and `style.css`.

## Layout

- The setup page is the narrow column of the sign-in page: the mark, a bar of three steps, one heading, one sentence, one control.
- One question per screen: name, passkey, sample. "Done" has no step bar and three optional cards.
- The sample request uses the real request's text block (ink edge, blue edge) and a waiting-colour badge "Sample · nothing is sent".
- Notes about scope (the localhost passkey) use a blue left edge. Errors use the refused colours and always end with what to do.

## Accessibility

- The step bar is decoration; the step is also said in text for screen readers ("Step 2 of 3").
- Every check in Add my phone is a sign and words, never colour alone.
- Buttons keep the page's 44 to 48 px heights. Focus moves to each new step's heading.

## Not decided here

The QR code on screen 6 is a placeholder. The real one is drawn by the page.
