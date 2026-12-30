# Contributing

Issues and pull requests are welcome.

```bash
npm run check    # types stripped and parsed
npm test         # all tests; the ones for the page need Chromium
npm run demo     # the page with made-up requests
```

There is nothing to install. Node 22.18 or later runs the TypeScript directly.

- **No dependencies.** That goes for running it and for the tests.
- **Test the "no" first.** Each rule needs a test that shows it refuses.
- **When in doubt, refuse.** An error never ends in an approval.
- **Made-up people only** in tests, examples and pictures. Use `example.com`.

Two tests use the real Portunus and Votum. Votum isn't public yet, so most people can only run the first. They are skipped unless you name their source folders in `PORTUNUS_SRC` and `VOTUM_SRC`. Portunus also needs `fido2` in that Python. Set `PORTUNUS_PYTHON` if it isn't the first `python3`.

There is no CI. Say in the pull request what you ran and what it printed.

GitHub Pages serves `docs/` from main. Edit the guides in `guide/` or the design story in `scripts/design.html`, then run `node scripts/guides.mjs` and commit the generated HTML with your changes. `npm run check` flags stale pages.

**A release** with the install scripts: after the version is tagged, run `node scripts/release.mjs <version> v<version>`. It writes `dist/human-review-<version>.tar.gz` and puts the version and its SHA-256 into `docs/install.sh` and `docs/install.ps1`. Attach the file to the GitHub release and commit the two scripts. Until then the scripts refuse, so nobody installs a file they can't check. To move to a newer Node, copy its sums from `https://nodejs.org/dist/v<node>/SHASUMS256.txt` into both scripts.
