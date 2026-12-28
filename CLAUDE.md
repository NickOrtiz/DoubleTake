# Double Take

Photographs two versions of a website and shows what really changed. Read README.md first.

## Rules

- Never report a missing, failed or moving page as "no change".
- Never hide a measured difference. If it is small, report it as slight.
- Never write to a website. Only visit pages.
- Never overwrite a run or saved pictures.
- Never make a before picture from the new version. If there is none, say so.
- Never commit screenshots or client data. Use invented pages in test/.
- src/core uses no files, network or browser. Put those in src/io.
- Double Take works without Blast Radius and CPTK. Do not import code from them.

## Commands

pnpm test
pnpm typecheck

## Order of work

1. Done: compare two running sites, with a report.
2. Done: save "before" pictures with the code version, and compare against them later.
3. Done: read verification-plan.json from Blast Radius, and add the results to its QA checklist. test/fixtures/blast-radius follows the real format. Check it with `blast-radius plan validate` when that format changes.
4. Next: an optional CPTK step, set up the same way as Blast Radius.
5. A trial on a real ticket with QA.
