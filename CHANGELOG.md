# Changelog

## v1.10.3

### Fixed

- Settings showed a tab twice when it was pressed while it was still loading, such as Recognition, the first tab of the demo: the first load came in after the second had cleared the tab and was added under it, with a second recognition log. Each draw of a tab now fills a pane of its own, and a load that comes in late fills a pane that is no longer on the page.

## v1.10.2

### Changed

- The module is in the Terraform Registry as `Tozapid/inventory-serverless/aws`, and the repository is renamed to `terraform-aws-inventory-serverless`, the name the Registry takes. A site takes the module as `source = "Tozapid/inventory-serverless/aws"` with `version = "X.Y.Z"` instead of `git::…?ref=vX.Y.Z`; the old address of the repository still redirects, so a site on a git source keeps working.
- `releases_repository` defaults to `Tozapid/terraform-aws-inventory-serverless`, and the link to the source on the page goes there.

## v1.10.1

### Fixed

- The release of a version is the tag `v1.10.1`, as the entry of this changelog writes it; the latest releases before it went out as tags without the `v`, such as `1.10.0`, and stay so.

### Changed

- The page tests in `tests/web` take `jsdom` 31 and `puppeteer-core` 25.19 (Dependabot, #26). Only the tests use them, never the site.

## v1.10.0

### Changed

- The functions run on Python 3.15 with lazy imports (PEP 810, `PYTHON_LAZY_IMPORTS=all`): a module loads when it is first used, so a cold start skips what the request does not need.

## v1.9.0

### Changed

- The demo is reset six hours after the first change instead of every hour, and not at all while nobody changes anything: most hours of a demo cost nothing now. The first change through the API (any request but a read that succeeds) makes a one-off schedule `<name>-reset` of EventBridge Scheduler, which calls the reset function `reset_delay_hours` later with the role `<name>-reset-scheduler` and then deletes itself; while it waits, further changes make none. The EventBridge rule of the hourly reset is gone. `reset_schedule` became `reset_delay_hours`, a number of hours (`0`, the default, no reset; `6` in the demo).
- The sign-in page of the demo says when it goes back to the start: six hours after a change.
- The settings of the demo no longer offer the password and two-factor authentication of the shared administrator: they are changed in Cognito, not through the API, so they would start no reset and could lock the next visitor out.

## v1.8.1

### Removed

- `demo/moved.tf`: the state of the demo already keeps its resources under `module.inventory`. A site that still has the resources at the top of its state moves them in its own root module before taking this version.

## v1.8.0

### Changed

- The repository is a Terraform module: the root makes no providers and no backend (the caller passes `aws` and `aws.global`), and an inventory is a module call pinned to a release tag, `git::https://github.com/Tozapid/inventory-serverless-aws.git?ref=vX.Y.Z`; a newer version of an inventory is a newer `ref`. The public demo is a call of the module in `demo/`, which the CI deploys (`working_directory: demo`); `demo/moved.tf` moves its resources under `module.inventory` in the state. The defaults are those of a private inventory (`demo = false`, no reset, invitation mails and photo recognition on); `name` and `admin_email` have none. The region comes from the provider, the tags from its `default_tags`; the zips of the functions are built in `.build/` of the root module. `examples/production/main.tf` is a starting point for production.
- An inventory on its own domain: `domain_name` and `route53_zone_name` add the certificate, the alias of the distribution and the A and AAAA records; the invitation names that address. Empty, the inventory answers at its CloudFront address, as the demo does.
- Passwords have at least 12 characters with upper and lower case letters, a digit and a symbol, in the user pool and in the fields of the page; `password_min_length` is gone. The demo administrator signs in with `Demo-Password-1`.
- Without a reset (`reset_schedule = ""`) none of its resources is made, the demo password in SSM included; `admin_password` empty makes Cognito mail the first user a temporary password. Apply no longer takes back a password or language the first user changed.
- Phones: a dialog fits the visible screen (`100dvh`), with its title and buttons in view under the bars of the browser.

## v1.7.0

### Added

- Drafts: what is typed in a card, or in the new box form, and not saved yet goes to the API a moment after typing stops and is kept for its user, so that it outlives closing the card, a reload and another device. A box with a draft is marked "draft" in the list (and so is the New box button) and opens being edited, with the date of the draft and a warning when the card changed after it. Saving the card or creating the box deletes the draft; so does deleting the box. Cancel and Esc throw it away, asking first when the text changed. The photo of the new box form is not part of the draft. The API keeps drafts under `USER#<email>`, `SK=DRAFT#<number>` or `DRAFT#NEW`: `GET /api/drafts`, `PUT`/`DELETE /api/drafts/boxes/<number>` and `/api/drafts/new`.
- The list column is dragged wider or narrower with the mouse on the splitter beside it, or with the arrow keys on it (Shift for bigger steps); a double click or Home brings the default back. The width is kept in the browser.

### Changed

- The list keeps its width whether a card is open or not; it no longer narrows when a card opens. Without a card the place of the card stays beside it.
- Closing a card being edited, opening another box, back and forward and the logo no longer ask about unsaved changes: the text stays as a draft. Hiding the new box form keeps its text too. The browser asks before closing the tab only while a draft is still on its way.

### Fixed

- Turning a photo (↺ ↻) made a new history entry and kept the photo before the turn in the bucket. The turned photo now takes the place of the old one: no entry, the history entries that showed the old photo show the turned one, and the old files are deleted.
- The preview of a photo picked for a new box is drawn on a canvas from the file itself instead of an object URL put into an `<img>`, which CodeQL reported as DOM text reinterpreted as HTML (`js/xss-through-dom`).
- The API log names the route of a request (`DELETE /api/boxes/*/history/* -> 200`) instead of its path, so box numbers, history ids and anything else a caller puts in the path stay out of CloudWatch. CodeQL reported the path as clear-text logging of sensitive data (`py/clear-text-logging-sensitive-data`): in the tests, ids read from API answers that also carry temporary passwords went into the next path.

## v1.6.0

### Added

- Trash: a deleted box is moved to Settings → Trash with its history and photos, after a confirmation that says so. Everyone restores a box from there; administrators delete it for good, history and photos included. The number of a box in the trash stays taken until then. The API keeps the card under `SK=TRASH`, listed from the `boxes` index under `gsi1pk = TRASH`: `GET /api/trash`, `POST /api/trash/<number>/restore`, `DELETE /api/trash/<number>` (administrators).
- Photos in the history: every new or turned photo is an entry with the earlier and the new photo side by side, opened full size on click. Earlier photos stay in the bucket while an entry shows them; deleting the entry deletes such a photo.
- Recognition: a prompt of your own in Settings → Recognition (empty is the built-in one; the answer language is added to it), and "Recognize all photos again" with the language chosen there. The prompt and model are saved first; the API goes through the boxes one at a time in the background (`POST /api/recognition/rerun`, stopped with `DELETE`), the tab shows how far it got, and each new description goes into the history as "Recognized again". The API function's time limit is now 900 s for these runs.
- Leaving a card being edited asks first if anything changed: Cancel, Close, another box in the list, back and forward, the logo, closing the tab. So does hiding the new box form with something typed in it.

### Changed

- With a card open, the list narrows to a column of about a fifth of the page and the card takes the rest, with the photo and the text side by side on a wide card. Without a card the list keeps the page.
- The description and contents fields grow with their text while it is typed.
- The history of a card is folded under its heading, with the number of entries, and opens on a click.

### Fixed

- A photo saved while editing a card wiped the text typed so far about ten seconds later, when recognition finished and the card was drawn again. The photo description and the history are now redrawn on their own; so is the photo description shown or hidden with its button, which wiped the text the same way.
- On an iPhone the page zoomed in on a field and no longer fitted the screen: fields use 16 px text on phones. The header of the page and of the card take less room there, and long words in a card wrap.
- A preview could not be deployed once the account held ten CloudFront public keys (`TooManyPublicKeys`), a limit that is not raised. A preview (`<name>-pr<N>`) now signs photo cookies with the key of the main site, which publishes its ids in the SSM parameter `/<name>/cloudfront-key-ids`; only the main site makes a key. `media_key_from` names another stack to borrow from, or `""` for a key of its own. The main site has to be deployed with this version before the first such preview.

## v1.5.0

### Added

- CloudFront access logs, optional: with `access_logs_bucket` set, the standard logs (v2) of the distribution go to that bucket under `cloudfront/<name>/` as JSON lines, for an overview of the account such as [account-serverless-aws](https://github.com/Tozapid/account-serverless-aws) to read. The CI passes the repository variable `ACCESS_LOGS_BUCKET`; unset, there are none.

## v1.4.1

### Fixed

- Settings → Version showed the word "null" under the version when no newer release was out.

### Changed

- A `CHANGELOG.md` entry no longer needs a date: `## v1.4.1`, `## v1.4.1 — 2026-10-12` and `## v1.4.1 — a title` all work. GitHub dates the release itself.

## v1.4.0 — 2026-10-12

### Added

- Settings → Version: the version of the site and the releases of the demo repository that came after it, with their notes. The API reads them from the Atom feed of the GitHub releases (`GET /api/version`) and keeps them an hour.
- Versions: every entry of this changelog starts with `vX.Y.Z`. After `main` is deployed, CI makes the tag and the GitHub release of the newest entry if it is not out yet. The site takes its version from the newest entry when it is deployed; `releases_repository` names the repository to compare with.

## v1.3.0 — 2026-10-12

### Changed

- The sign-in page no longer says it is for invited users only; it links to the source code on GitHub beside the language menu, as Hide My Email does.
- Settings as in Hide My Email: the new password is typed twice; two-factor authentication (the name in place of "two-step sign-in" everywhere) shows its state and one button, and pairs in two numbered steps (scan the code or type the key, then the code from the app); the language is a drop-down, as on the sign-in page.
- `.terraform.lock.hcl` is no longer kept in the repository (it is in `.gitignore`): `terraform init` takes the newest AWS provider within the constraint in `terraform.tf`.

## v1.2.0 — 2026-10-11

### Changed

- CI: the jobs moved to the shared reusable workflow of [Tozapid/demo-ci-cd-skeleton](https://github.com/Tozapid/demo-ci-cd-skeleton); `.github/workflows/terraform.yml` is a short caller, the same in all three projects. The Lambda tests run by discovery (`*_test.py`), the page tests run where `tests/web` exists, the state key is `<repository>/terraform.tfstate`.
- `main` is protected: changes go through pull requests, merged by squash once the checks `ci / Terraform format and validate`, `ci / Lambda tests` and `ci / Frontend tests` pass; merged branches are deleted.
- AWS access through GitHub OIDC: the plan and apply jobs run in the environment `demo` and assume the role in the variable `AWS_ROLE_ARN` (role `github-inventory-serverless-aws`, an entry of `github_roles` in the stack `iam-github-oidc` of the account repository). The secrets `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` and the deploy user with its access key are gone.
- Deploy from a branch: a manual run of the workflow applies the branch it was started from, not only `main`, over the same demo site; the run summary names the branch and warns that the next push to `main` replaces it. Applies from different branches wait for each other.
- The page: one design shared with the sibling projects (Hide My Email, the box inventory and the wiki): the same block of variables and components opens `web/styles.css` in all three and is kept identical — an indigo accent, system fonts, rounded cards, fields, buttons, dialogs, settings, tables and toasts. Light and dark themes follow the system setting. Square corners, the paper colours and serif headings are gone; the box number badge and the selected row use the accent. The photo viewer stays dark in both themes, labels print black on white as before.
- New favicon in the shared style (a box on indigo); it is also the logo on the sign-in card and in the top bar, in place of the letter mark.

## v1.1.0 — 2026-10-10

### Added

- Keyboard shortcuts: ⌘Enter (Ctrl+Enter) saves the card being edited or creates the new box; I, J and L sit like arrow keys: I edits the open card, J opens the previous box of the list as shown and L the next one, loading the next page at its end. Esc leaves editing even from a field, and closes the new box form; if anything was typed, it asks first. Letters go by their place on the keyboard, so they work in any layout, and do nothing while typing, while a card is being edited, or with the settings or the photo viewer open. The buttons show the shortcut on hover.
- Labels: the settings have a Labels tab with every box ticked, "Select all", "Clear all" and a Print button, and the label options: width and height in mm (30 × 50 by default; the A4 grid follows, with 5 mm free at the edges and the grid centred, e.g. 6 × 5 = 30), the QR code size and the font size in mm (empty is automatic: the QR code takes 80% of the label width, at most 55% of its height under text, with as much white above as beside it to cut along; the text takes the largest size that fits, a chosen size is used as it is), the font (monospace, sans serif or serif) and what goes under the QR code (the number, the name — the first line of the description — or both). The options are kept in the browser (`localStorage`, key `inventory-labels`), and a sample label shows them. The QR code links to the card (`https://<site>/box/<number>`); on a wide label it sits on the left with the text beside it. The text takes the largest size that fits, measured in the page; words are not broken, and only a number that would come out under 4 mm may break between letters. Sheets are built in the page, shown only to the printer, with a dashed line to cut along; print at 100% with no margins.
- Sorting of the list: by index (the default), by name, recently changed first or newest first. The index is the box number from its address, `/box/<index>`, with numbers inside compared as numbers: `2` before `12`, `A-9` before `A-10`, `12` before `12a`. The name is the first line of the description without Markdown, as in the card title; case does not matter, `ё` counts as `е`, and boxes without a description go last, by index. The choice is kept in the browser (`localStorage`, key `inventory-sort`) through searches, edits and reloads; sorted by a date, each row shows that date. The API takes `sort=number|name|updated|created` on `GET /api/boxes`, `number` (by index) when left out. It reads every matching card, sorts it and pages by position (the `cursor` is an offset); the `gsi1sk` key of the DynamoDB index is unchanged, so nothing has to be migrated. New boxes get `created_at`; older ones get the time of their first history entry (or of their last change) the first time the list is sorted by it, and keep it. The demo reset writes `created_at` for the example boxes.
- Search in the history, a separate option off by default: the "in history" box next to the search field also looks through earlier contents, comments and photo descriptions. A box found only there is marked "found in history". The API takes it as `history=1` on `GET /api/boxes`.
- The photo description written by recognition goes into the history of the box, signed by whoever uploaded the photo; replacing a photo records its old description going away. History entries carry `field` (`contents` or `hidden_text`), and the card labels each entry.
- Photo rotation: a portrait photo is turned 90° clockwise on upload and stored landscape (`PORTRAIT_TURN` in `web/app.js`); the browser turns it while re-encoding, so the stored files are already turned. While editing a card, ↺ and ↻ turn the saved photo by 90°. A turned photo is saved with `keep_description: true`: its recognized description stays, with no new recognition and no history entry.
- Administrators delete single history entries with the "Delete" button in the entry header, after a confirmation. `GET /api/boxes/<number>/history` returns an `id` for each entry; `DELETE /api/boxes/<number>/history/<id>` removes it, 403 for everyone else.
- Recognition log: every attempt is written per user (`USER#<email>`, `SK=RECOG#...`) with the box, model, outcome, duration and description length. A Grok error keeps its HTTP code and body (up to 2000 characters, with the key cut out); an empty answer keeps `status`, `incomplete_details` and the `output` block types. A replaced photo, a deleted box, a missing key, a timeout and a failed start of the background task are recorded too. An attempt is written as running first; if it has not finished after three minutes, the log shows "Did not finish". The Recognition tab lists the last 50 attempts (`GET /api/settings/recognition-log`); administrators can switch to everyone's last 100 (`GET /api/admin/recognition-log`), read from the `boxes` index under `gsi1pk = RECOG`. DynamoDB TTL on `expires_at` removes entries after 30 days; in the demo the hourly reset wipes them anyway.

### Changed

- New example photos of the demo: drives (box 1), a toolbox (2), a label printer (3) and cables (12), re-encoded without metadata at 2560 and 1280 px. The example boxes and their hidden photo text follow the photos; searching for `spanners` or `rolls` finds a box by its photo. The CC0 photos and their credits are gone.
- Fixed: opening boxes quickly one after another (2 → 3 → 2) let the first, late answer redraw the card, over an edit already started. Each opening now has a ticket and only the latest one draws the card; E waits until the selected card is shown.
- The interface tests serve the page with the Content-Security-Policy from `locals.tf`, as CloudFront does. The page sets inline sizes through the DOM (`style.cssText`), which `style-src 'self'` allows; a `style` attribute is dropped by it, which made the label sample and sheets ignore their sizes on the site.
- The photo view lays tiles out row by row in the order of the list (a CSS grid instead of CSS columns, which filled column by column): up to three columns of at least 220px, two on a phone.
- A row of the list shows the number and the name (the first line of the description) on one line, and the rest of a longer description below it, smaller and without a frame. The number plate no longer stretches across the row.
- "Contents history" on the card is now "History", since it holds photo descriptions too.
- The Grok key is write-only: `GET /api/settings` returns `grok_key_set` and the last four characters in `grok_key_hint` (for keys of 12 characters or more), never the key. The key field in the settings stays empty; saving it empty keeps the stored key, `remove_key: true` deletes it, and the settings have a "Delete key" button.
- GitHub Actions on Node.js 24: `actions/checkout@v7`, `actions/setup-python@v7`, `actions/setup-node@v7`, `hashicorp/setup-terraform@v4`, `aws-actions/configure-aws-credentials@v6`.
- `dynamodb.tf`: the keys of the `boxes` index are `key_schema` blocks instead of the deprecated `hash_key` and `range_key` (AWS provider 6.x).

## v1.0.0 — 2026-09-30

### Added

- First public version, from the private box inventory: boxes with a number, description, contents in Markdown and a photo; search including hidden photo text; history of the contents; optional Grok photo recognition; optional two-step sign-in (TOTP); user administration; interface in English, Russian, French and Italian.
- Demo mode, as in [wiki-serverless-aws](https://github.com/Tozapid/wiki-serverless-aws): the sign-in screen shows and fills in `admin@example.com` / `admin123`; invitations show the temporary password instead of sending email; an hourly reset wipes boxes, photos, history and users, restores the admin (with two-step sign-in off) and writes seven example boxes, four with CC0 photos.
- The `recognition` switch, off in the demo: every visitor shares the admin account and would see a stored API key. The example boxes carry hidden text instead, so search by photo contents still works.
- The site runs on the CloudFront address with its default certificate; no domain of its own is needed.
- Lambda tests and frontend tests (translations; the interface in headless Chrome), run in GitHub Actions before every apply.
