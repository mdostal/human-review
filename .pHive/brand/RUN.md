# The full look: what ran

| Step | Skill | How it ran | Files | State |
| --- | --- | --- | --- | --- |
| 0. Look | plugin-hive:kickoff not needed: `.pHive/project-profile.yaml` exists | Read the repo and our other products, measured contrast | this file | done |
| 1. Brand | plugin-hive:brand-system | Its own ui-designer agent. Contrast measured by script and measured again. The skill's logo handoff is step 2 | `brand-system.yaml`, `brand-guide.html`, `fonts/` | done |
| 2. Logo | plugin-hive:logo-exploration | The skill's image tool failed: "openai-image: Skipping connection (recent failure cached…)". Used the brand kit: the hive's own code, Gemini, GPT Image and Grok, two rounds of three ideas, 144 pictures | `logo-explorations/20261229T042500Z/`; every candidate on the branch `archive/logo-explorations` | done |
| 3. Judges | brand kit | 18 candidates, 30 of 30 AI judges scored, 30 of 30 argued and voted. They stand in for people | `logo-explorations/20261229T042500Z/panel.md`, `panel.json`, `top5.png` | done; the owner picked 4g3b (`selected.yaml`) |
| 4. Logo files | none (potrace) | Traced from the picked picture: 99.5 percent overlap, no edge off by more than one pixel of it | `logo/`, `logo/USAGE.md`, the icons in `docs/` | done |
| 5. Motion | motion-director | Followed its rules: plain CSS, three movements with a reason each (a fourth, smooth scrolling, went in the review; a fifth, a closing sheet, lost the vote), a version for reduced motion. No opening animation | `docs/motion.css` | done |
| 6. Tokens | plugin-hive:design-system | Its own ui-designer agent made 68 tokens. `scripts/tokens.mjs` makes the CSS and fails in `npm run verify` on a difference or low contrast | `tokens.json`, `tokens-preview.html`, `docs/tokens.css`, `scripts/tokens.mjs` | done |
| 7. Screens | plugin-hive:design | | | not run |
| 8. Judge the screens | plugin-hive:design-review, ariadne-ui-overhaul | | | not run |
