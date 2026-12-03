# GhostTester demo site

A small, public site with **deliberate bugs**. It exists so GhostTester can be tested against something with a
known answer, and so a demo video has something to find.

- Static HTML, CSS and two small scripts. No build, no server code, no forms, no cookies, no analytics.
- Nothing loads from another site, so the bugs below are the only things a scan can find.
- Every page says the bugs are deliberate and carries `noindex`, so it stays out of search results.
- The "shop" is not real. Nothing on it sends or stores anything.

> **Temporary, for a demo video:** bug 1 below is currently fixed (the link goes to `/features.html`), so a scan finds
> five problems and the score is 68. Reverting the commit "demo: temporarily fix the pricing-old.html link" restores
> all six and the score of 58.

## The planted bugs

| # | Page | What is wrong | What GhostTester should report | Severity |
|---|---|---|---|---|
| 1 | `/` | A link to `/pricing-old.html`, which does not exist | `broken_link`, status 404 | high |
| 2 | `/` | A link to `https://ghosttester-demo-gone.invalid/`. The `.invalid` ending is reserved, so it can never resolve | `broken_link`, external, host cannot be resolved | medium |
| 3 | `/` | The script calls `console.error("Demo: newsletter widget failed to load")` | `console_error` | medium |
| 4 | `/features.html` | The script reads `.find` on an undefined value and throws a `TypeError` | `page_error` | high |
| 5 | `/` | The script calls `fetch("/api/featured")`, which returns 404 | `failed_request`, a same-site `fetch` | high |
| 6 | `/features.html` | `<img src="/img/missing-ghost.png">`, a file that does not exist | `failed_request`, a same-site image | medium |

The browser also logs `Failed to load resource ... 404` for bugs 5 and 6. GhostTester drops those lines because the
failed-request findings already report them, so they must not appear as separate findings.

### Clean pages

`/about.html` and `/contact.html` have nothing wrong. A scan that reports anything on them is inventing problems.

### Expected report

Three high and three medium findings:

```
score = 100 - (20 x critical + 10 x high + 4 x medium + 1 x low)
      = 100 - (0 + 30 + 12 + 0)
      = 58     label: "Haunted"
```

The home page links to **Features first**, then About, then Contact. GhostTester visits the start page and then
follows navigation links in order, so even the default scan of 2 pages (`MAX_PAGES=2`) reaches `/features.html` and
finds all six bugs. A scan of 1 page finds bugs 1, 2, 3 and 5 only.

### Buttons (for the optional dead-button check)

The home page also has four buttons. They are harmless and only matter if the optional dead-button task is built.

| Button | Behaviour | Expected |
|---|---|---|
| Save draft | No handler, does nothing | flagged as a **possible** dead button |
| Show menu | Shows and hides a list | not flagged |
| Delete account | Changes a line of text on the page, sends nothing | **never clicked** (its name is on the click denylist) |
| Log out | Changes a line of text on the page, sends nothing | **never clicked** (its name is on the click denylist) |

If the dead-button task is built, the expected report gains one `low` finding and the score becomes 57.

## Run it locally

Any static server works. A missing file must answer with a real 404 (bug 1 depends on it).

```
cd apps/demo
python3 -m http.server 8000
```

Then open <http://localhost:8000>. GhostTester itself refuses `localhost`, so scan the deployed copy.

The test `apps/scanner/test/demo-site.e2e.test.ts` loads every page in a real browser and checks that the bugs above
are present and that nothing else is wrong. If you change the demo, that test and this table must change together.

## Deploy to Vercel

1. In Vercel choose **Add New...**, then **Project**, and import the `ghosttester` repository.
2. Set **Root Directory** to `apps/demo`.
3. Set **Framework Preset** to **Other**. Leave **Build Command** and **Output Directory** empty (no override).
4. Name the project (for example `ghosttester-demo`) and click **Deploy**.
5. Open the project's **Settings**, then **Deployment Protection**. Make sure the scope is **Standard Protection**
   (production stays public) or that protection is off. It must not be **All Deployments**.
6. Use the **production domain** (`https://<project-name>.vercel.app`), not a long per-deployment address, which
   Standard Protection locks behind a Vercel login.
7. Check it works the way the scanner will see it, without logging in: `curl -I https://<project-name>.vercel.app/`
   should answer `200`, and `curl -I https://<project-name>.vercel.app/pricing-old.html` should answer `404`.

`vercel.json` keeps the site honest: no clean-URL rewrites (so a missing file stays a 404) and an `X-Robots-Tag: noindex`
header on every response.
