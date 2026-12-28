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

## Results

| Result | Meaning |
| --- | --- |
| No change | Every pixel is the same |
| Changed | The pages differ, and each version looks the same on a second visit |
| Changed (slight) | Pixels differ, but too little to see easily |
| Not certain | The page moves or changes by itself, so a difference proves nothing |
| Page is missing | The page worked before and now gives a "not found" error |
| New page | There is nothing to compare it with |
| Could not compare | A server error, a redirect or a page that did not load. The report gives the reason |
| Not checked | The run stopped early |

A change is not always a fault. "No change" covers the first view of the page only.

## How it avoids false alarms

1. It loads images that wait for scrolling, waits for fonts, and turns animations off.
2. It repeats each screenshot until two in a row are identical.
3. It lines up the two pages first. If a new section pushes content down, only the new section counts.
4. When the pages differ, it visits both again. If a version differs from itself, the result is "Not certain".

Videos, chat windows and forms from other sites are the usual cause of "Not certain". `--block-outside` leaves them out, and the report lists what was blocked. If the site's own images come from another host, add `--allow <host>`.

## Limits

- It tests the first view for a signed-out visitor. It does not open menus, hover, submit forms or sign in.
- It uses Chromium only.
- It lines up whole rows. If one of two columns moves, everything beside and below the move in that column counts as changed.
- It does not check which code a site runs. `--before-version` and `--after-version` are notes from you.
- Content that differs between the two sites shows up as a change, even if the code is the same.
- Pages taller than 30,000 pixels are not compared.
- Self-signed certificates are accepted for local sites only, such as `.test` and `localhost`.

## Client data

Screenshots can hold client data. Keep them in `runs/` or `.local/`, which Git ignores, and share reports in approved places only.

## Output

`visual-evidence.json` holds every result, with checksums for the pictures. `report.html` is made from it. A run never overwrites an earlier one.
