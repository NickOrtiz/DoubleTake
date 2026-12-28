# Double Take

Double Take photographs two versions of a website and shows what really changed.
It makes a report with before and after pictures for each page.

It runs on your computer. It uses no AI and sends nothing to another service. The websites you name see normal page visits.

## Quick start

You need Node 24 or later and pnpm.

```sh
pnpm install
pnpm exec playwright install chromium

node src/cli.ts compare \
  --before https://example.com --after https://staging.example.com \
  --page / --page /about/ --out runs/first
```

Open `runs/first/report.html`. It needs no server, and it still works after you move or zip the folder.

For many pages, use `--pages pages.json`:

```json
["/", "/about/", { "path": "/old-address/", "afterPath": "/new-address/" }]
```

Run `node src/cli.ts --help` for every option.

## Save pictures now, compare later

A local site usually runs one version at a time. Save its pictures before the work starts:

```sh
node src/cli.ts save --site https://example.test --pages pages.json \
  --repo <the site's Git folder> --out runs/TASK-42-before
```

Compare after the work is done:

```sh
node src/cli.ts compare --saved runs/TASK-42-before --after https://example.test \
  --after-repo <the site's Git folder> --out runs/TASK-42
```

- **Save every page you might need.** Nobody knows at the start which pages a ticket will change. A page without a saved picture gets the result "No before picture". Double Take never makes one from the new version.
- **Save before any work starts.** `--repo` records the commit, and the report warns you if there were uncommitted changes.
- Use `--page` or `--pages` with `compare` to check only some of the saved pages.
- The comparison uses the same screen widths and blocking as the saved pictures. It refuses to run with a different browser version, because that would show false changes.
- Each page is visited twice while saving, to find pages that change by themselves. This cannot be done later.
- Content edits between the two moments also show up as changes.

## With Blast Radius

[Blast Radius](https://github.com/NickOrtiz/BlastRadius) predicts which WordPress pages a code change can affect. Double Take shows which of them really changed.

```sh
# Before the work: every page that Blast Radius knows
node src/cli.ts save --site https://example.test --inventory inventory.json \
  --repo <the site's Git folder> --out runs/TASK-42-before

# After the work: run Blast Radius, then
node src/cli.ts compare --plan <blast radius output>/verification-plan.json \
  --saved runs/TASK-42-before --after https://example.test \
  --after-repo <the site's Git folder> --out runs/TASK-42
```

Give QA the whole output folder. `checklist.md` is the Blast Radius checklist with a result next to each page. It links to the pictures in `report.html`.

- Double Take checks every affected page, also the ones that Blast Radius left off the QA list to keep it short. Use `--listed-only` to skip those.
- `--every-saved-page` also checks the other saved pages. It finds changes that Blast Radius did not expect.
- It never ticks a box. Pictures do not test hover, the keyboard or how a feature works.
- The checklist warns you if the pictures and the analysis are about different commits.
- Double Take reads the files and does not change them.

## Results

| Result | Meaning |
| --- | --- |
| No change | Every pixel is the same |
| Changed | The pages differ, and each version looks the same on a second visit |
| Changed (slight) | Pixels differ, but too little to see easily |
| Not certain | The page moves or changes by itself, so a difference proves nothing |
| Page is missing | The page worked before and now gives a "not found" error |
| New page | There is nothing to compare it with |
| No before picture | Nobody saved a picture of this page, so nothing was compared |
| Could not compare | A server error, a redirect or a page that did not load. The report gives the reason |
| Not checked | The run stopped early |

A change is not always a fault. "No change" covers the full page as it first loads, and nothing after that.

## How it avoids false alarms

1. It loads images that wait for scrolling, waits for fonts, and turns animations off.
2. It repeats each screenshot until two in a row are identical.
3. It lines up the two pages first. If a new section pushes content down, only the new section counts.
4. When the pages differ, it visits both again. For saved pictures, it uses the second visit from the day they were saved. If a version differs from itself, the result is "Not certain".
5. Chromium can draw the same photo in two almost equal ways. If a difference is too faint to see, Double Take makes up to four more visits and checks whether the old picture comes back.

Videos, chat windows and forms from other sites are the usual cause of "Not certain". `--block-outside` leaves them out, and the report lists what was blocked. If the site's own images come from another host, add `--allow <host>`.

## Limits

- It tests each full page as it first loads for a signed-out visitor. It does not open menus, hover, submit forms or sign in.
- It uses Chromium only.
- It lines up whole rows. If one of two columns moves, everything beside and below the move in that column counts as changed.
- It does not check which code a site runs. The commit comes from the folder you name, and version notes come from you.
- Content that differs between the two sites shows up as a change, even if the code is the same.
- Pages taller than 30,000 pixels are not compared.
- Self-signed certificates are accepted for local sites only, such as `.test` and `localhost`.

## Client data

Screenshots can hold client data. Keep them in `runs/` or `.local/`, which Git ignores, and share reports in approved places only.

## Output

`visual-evidence.json` holds every result, with checksums for the pictures. `report.html` is made from it. A folder of saved pictures holds `snapshot.json`. Nothing is ever overwritten, and a saved picture that someone changed is refused.
