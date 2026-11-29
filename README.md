# KindleOS

Tools for a jailbroken Kindle Paperwhite 4 running KOReader.

- `tools/merge_chapters.py` merges chapters into one file.
- `site/` is a private library website (upload page + OPDS catalog for KOReader) that runs on Vercel.

## 1. Merge manga chapters

PDF chapters become one PDF, image folders and CBZ/ZIP chapters become one CBZ.
Chapters are ordered naturally (chapter 2 before chapter 10). Your originals are never
changed and an existing output file is never overwritten.

```bash
python3 tools/merge_chapters.py one-piece-1-10.pdf ~/Downloads/op/ch*.pdf
python3 tools/merge_chapters.py one-piece-vol1.cbz ~/Downloads/one-piece/
python3 tools/merge_chapters.py --dry-run out.pdf ~/Downloads/op/*.pdf   # only show the order
```

PDF merging uses `pdfunite` (package `poppler-utils`, already installed on this PC).

## 2. The library site (`site/`)

What it does:

- `https://YOUR-SITE.vercel.app/` is the web page: upload files to a shelf (Books, Manga, Apps, Other), download, delete.
- `https://YOUR-SITE.vercel.app/opds` is the catalog you add in KOReader. It lists Books, Manga and Other.
- `/api/catalog` is a JSON list of everything including Apps, for a future Kindle app installer.
- Everything asks for the password (user `kindle`). Files live in a **private** Vercel Blob store.

Notes:

- KOReader's catalog browser only shows files it can open (epub, pdf, cbz, ...). A `.zip` app package is therefore
  not in `/opds`; apps are served by `/api/catalog` instead.
- Vercel Hobby (free) includes 1 GB of Blob storage and 10 GB of transfer per month (checked on Vercel's pricing page, Nov 2026).
  Large manga collections fill 1 GB quickly.
- One file must stay under 3.5 GB (the Kindle's storage cannot hold 4 GB files).
- Uploading never overwrites: a file with the same name is refused. Delete asks for confirmation.

### Try it on this PC first

```bash
cd site
npm install
node --test test.js        # 12 automated checks
npm run dev                # http://localhost:3000  user: kindle  password: test-password-123
```

Local files go in `site/.data/` (ignored by git). This mode never touches Vercel.

### Put it on Vercel

Run these in `kindleos/site`. Each one is explained so you know what it does:

```bash
npx vercel login
```
Signs the Vercel command-line tool in to your Vercel account (downloads the `vercel` CLI on first use).

```bash
npx vercel link
```
Creates a Vercel project for this folder (answer the questions; the defaults are fine).

```bash
npx vercel blob create-store kindleos-library --access private --yes
```
Creates the private file store and connects it to the project. Private means only the site can read the files.

```bash
npx vercel env add LIBRARY_PASSWORD production
```
Asks you for the password. Type it yourself. Use a long passphrase (at least 8 characters is enforced; 16+ is better),
because anyone who finds the address can try to guess it.

```bash
npx vercel deploy --prod
```
Publishes the site and prints its address.

If the address shows a Vercel login page instead of the site's own password box, turn off
"Deployment Protection" for production in the project's settings; KOReader cannot pass a Vercel login.

### Add the catalog in KOReader

In KOReader open the top menu, go to the search/OPDS catalog entry (the exact name differs between versions),
add a catalog with the address `https://YOUR-SITE.vercel.app/opds`, user `kindle` and your password.

### What was not tested

Everything was tested on this PC with the real handlers and a local folder. The real Vercel Blob upload, the Vercel
deployment and the KOReader catalog screen could not be tested from here, so the first upload on Vercel and the first
catalog open on the Kindle are the real checks.
