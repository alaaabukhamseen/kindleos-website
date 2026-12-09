# KindleOS Website

A private website that controls your Kindle. Send wallpapers and books, change Kindle settings, and see what happened
at the last sync. It is the other half of **[kindleos](https://github.com/alaaabukhamseen/kindleos)**, the Kindle side
(a KOReader plugin). The Kindle cannot be reached from the internet, so it **pulls**: in KindleOS you tap
**Sync with my website** and the Kindle downloads what is new and applies your settings.

| Tab | What you do there |
|---|---|
| **Kindle** | How to connect, what happened at the last sync (files received, settings applied, problems, battery, free space) and an Activity list of the last syncs. |
| **Wallpapers** | Make a wallpaper from a photo or from text (Arabic works) with a live preview of the exact Kindle screen, add it, and choose what the Kindle shows when it sleeps: random, in order, one only, or leave it. |
| **Books** | Upload books and manga (works from a phone too). Rename or delete files. They land in `KindleOS Library/Books` and `KindleOS Library/Manga` on the Kindle. |
| **Notes** | Write notes that appear on the Kindle (KindleOS > Notes); notes written on the Kindle appear here. Newest edit wins. The Kindle's password may add and change notes, and nothing else that writes. |
| **Words** | The word lists Hangman and Barra Alsalfa play with, in English and Arabic. Add, rename or remove categories and words, then Save: the Kindle gets the new lists at its next sync, with no new version and no Update. |
| **Settings** | Switch on **Set** next to a setting to send it: dark mode, how often the screen flashes, sleep timer, default font size, menu language, KindleOS options. Settings you leave off stay as they are on the Kindle. |
| **Updates** | A backup route only: KindleOS normally updates straight from GitHub (**Update** in KindleOS on the Kindle). Here you can upload a signed zip and its `.json` if GitHub has nothing. |
| **Other files** | Apps and other files. Stored here, never sent to the Kindle automatically. |

Also: `/opds` is a catalog you can add in KOReader to browse your books directly (optional), `/api/catalog` is a JSON list.

## How the Kindle stays safe

- **Two passwords.** `LIBRARY_PASSWORD` does everything. `LIBRARY_DEVICE_PASSWORD` (recommended) is the one you type on the
  Kindle: it can only read files, fetch the settings and report its sync, so a lost Kindle cannot upload, delete or change
  anything here.
- **The Kindle only applies the 9 settings** listed in `lib/settings-schema.json` (the plugin carries an identical copy).
  Unknown or out-of-range values are refused, so even a hacked website cannot make the Kindle change anything else.
- **Nothing is deleted or overwritten on the Kindle.** A file with the same name is left alone. Downloads go to a `.part`
  file first and are renamed only when complete. File names with `/`, `..` or odd characters, unknown shelves and impossible
  sizes are refused.
- Apps are never installed automatically. KindleOS updates are never pushed either: they install only when you press **Update** on the
  Kindle, and only if they are signed with a secret key that this website never has (so a hacked website cannot send the Kindle code).
- Settings are applied only when you changed them here since the last sync, so a change you make on the Kindle is not undone
  every time you sync.

## Deploy it on Vercel

You need a free Vercel account and this repository on GitHub. Nothing to install on your computer.

1. **Import the repository.** On vercel.com: **Add New... > Project > Import Git Repository**, pick this repository (Vercel asks
   to connect to GitHub the first time: allow it for this one repository). Leave **Framework Preset** on *Other* and **Root Directory**
   on `./`.
2. **Add the two passwords before you deploy.** Open **Environment Variables** on the same page and add:
   - `LIBRARY_PASSWORD`: your website password. Use a long passphrase (at least 8 characters is enforced, 16+ is better).
   - `LIBRARY_DEVICE_PASSWORD`: a *different* password for the Kindle (at least 8 characters).
   Then press **Deploy**. (Until the file store below exists, uploads will not work.)
3. **Create the private file store.** In the project open the **Storage** tab > **Create Storage > Blob**. Choose access **Private**,
   give it a name, tick **Add a read-write token env var to this connection**, and press **Create**. It connects to the project.
4. **Deploy again** so the site sees the store: **Deployments > the latest one > ... > Redeploy**.
5. Open the address Vercel gives you. The browser asks for a login: user `kindle`, password = `LIBRARY_PASSWORD`.

If the address shows a Vercel login page instead of the site's own password box, turn off **Vercel Authentication** for production in
**Settings > Deployment Protection**; the Kindle cannot pass a Vercel login.

Command-line alternative (from a clone of this repo): `npx vercel login`, `npx vercel link`,
`npx vercel blob create-store kindleos-files --access private --yes`, `npx vercel env add LIBRARY_PASSWORD production`,
`npx vercel env add LIBRARY_DEVICE_PASSWORD production`, `npx vercel deploy --prod`.

Good to know: Vercel Hobby (free) includes 1 GB of Blob storage and 10 GB of transfer per month (checked on Vercel's pricing page,
Nov 2026), so a large manga collection fills it quickly. One file must stay under 3.5 GB (the Kindle's limit).

## Shared mode: a website anyone can open (no password)

Normally the site is yours alone (one password). If you want to run a **shared** site that anyone can open and use, set
`KINDLEOS_OPEN=1` and a long random `KINDLEOS_SECRET` (at least 32 characters; it signs the visitors' cookies) instead of
`LIBRARY_PASSWORD`. Then:

- Every visitor gets a **private space**, remembered in their browser. Nobody sees anyone else's files, notes or settings.
- To link a Kindle, KindleOS > Connection > **Pair with a website** shows a short code, and the visitor types it on the
  website (Kindle tab). The Kindle then receives its own secret key, once. After that it syncs without typing anything.
- Books, manga and wallpapers **wait on the server only until the Kindle has them**. When the Kindle reports that it
  received a file, the website deletes its copy (the Kindle keeps its own). Files nobody collects are deleted after 7 days.
  Only small things stay: notes, settings and the names of wallpapers.
- The one catch: uploads are switched on only after a Kindle has been linked, which also keeps anonymous visitors from
  using your storage. Per visitor: 150 MB per file, 250 MB and 40 files waiting at once.
- Pairing and new spaces are rate limited. Because everything is stored in **your** Vercel Blob store, also set a spending
  limit in your Vercel account.

The Updates and Other files tabs are hidden on a shared site. Not tested on a busy public site yet.

## Connect the Kindle (once)

1. Install KindleOS on the Kindle (see the **kindleos** repository).
2. On the Kindle: **KindleOS > Sync with my website > Set up**. Type the website address (for example `my-site.vercel.app`) and the
   **Kindle password**.
3. Tap **Sync now**. From then on, after you add things here, tap **Sync now** (or switch on "Sync with this website when KindleOS
   opens" in the Settings tab).

## Run it on your computer

```bash
npm install
npm test            # 47 automated checks: access rules, settings, sync manifest, updates list, wallpaper maths
npm run dev         # http://localhost:3000   user: kindle   password: test-password-123 (local test mode only)
```

Local mode keeps files in `.data/` (git ignores it) and never touches Vercel. The browser code is bundled into `public/app.js`
(`npm run build:client`); that file is committed because Vercel does not build this project.

## Tools

`tools/merge_chapters.py` merges manga chapters into one PDF or CBZ before you upload them
(`python3 tools/merge_chapters.py one-piece-1-10.pdf ch*.pdf`). It never changes your originals or overwrites a file.

## What was not tested

Tested on a computer with the real website code, a local folder and the real KindleOS plugin in KOReader desktop (including a
deliberately malicious website). Not tested yet: the real Vercel deployment and Blob upload, HTTPS from the Kindle, the Kindle's
own Wi-Fi, and download speed there.

## Suggest or add something

You are welcome to suggest ideas, report bugs and send code. I decide what goes in: every suggestion and pull request gets a yes or a
no. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the rules, then open an [issue](https://github.com/alaaabukhamseen/kindleos-website/issues/new/choose).

## License

MIT, see [LICENSE](LICENSE).

## Storing files in Supabase instead of Vercel Blob

Vercel Blob's free plan has small limits. The site can keep its files and settings in **Supabase Storage** instead.

1. Make a free project at supabase.com. Open **Project Settings > API** and copy the **Project URL** and a server key: the new **Secret key** (`sb_secret_...`) or the legacy **service_role** key (the legacy keys are retired in early 2027).
   The service_role key is a secret: it only goes into Vercel's settings, never into the website or GitHub.
2. In Vercel, **Settings > Environment Variables**, add `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`, then redeploy.
   The private bucket (`kindleos`) is created on first use. Optional: `SUPABASE_BUCKET` (another bucket name) and
   `SUPABASE_MAX_MB` (largest file; 50 by default, which is what Supabase's free plan allows).
3. Check it against your real project once: `SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node tools/check_supabase.mjs`

With both variables set, Supabase is used and Vercel Blob is not. File names are stored in an encoded form, so Arabic
names, spaces and `# ? &` all work. Files that were in Vercel Blob are not moved over.

### Big books are cut into parts automatically

When the storage limits one file (Supabase: 50 MB), the upload page cuts any bigger file into parts of about 48 MB
(`Name.azw3.kos-part-0001-of-0012`, ...) and sends them one after the other, trying a failed part again up to 3 times. The
website shows the parts as ONE file, and the Kindle downloads them as one file (with resume), so nothing changes for you.
A file may be up to 1 GB in total on the shared site. An upload that stops half way is cleaned up (at once by the page, or
after a day by the website). The storage itself still has its own total space (Supabase free: 1 GB).

## Storing big files in S3-compatible storage (Backblaze B2, Cloudflare R2)

For files bigger than Supabase's free 50 MB. Files up to 1 GB are accepted by default (`S3_MAX_MB` changes that). If an S3-compatible
storage and Supabase are both set up, the S3 one is used.

**Backblaze B2** (about 10 GB free; check at signup whether it asks for a card):
1. Make a Backblaze account, then **Buckets > Create a Bucket**: private, any name. Note the bucket's **Endpoint** (like
   `s3.us-west-004.backblazeb2.com`); the region is the middle part (`us-west-004`).
2. **Application Keys > Add a New Application Key**, limited to that bucket, with read and write. Copy the **keyID** and **applicationKey** (shown once).
3. In Vercel add `S3_ENDPOINT` (`https://` + the endpoint), `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` (the keyID) and
   `S3_SECRET_ACCESS_KEY` (the applicationKey), then redeploy.
4. Check it once, and let the script set the browser-upload (CORS) rule:
   `S3_CORS_ORIGIN=https://your-site.vercel.app S3_ENDPOINT=... S3_REGION=... S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... node tools/check_s3.mjs`
   If the script cannot set CORS on your storage, set it in the storage's own CORS settings: allow origin = your site, method `PUT`, any header.

**Cloudflare R2** works the same way (needs a payment card on file): use `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
(region "auto"). CORS policy in the bucket's settings: `[{"AllowedOrigins":["https://your-site.vercel.app"],"AllowedMethods":["PUT"],"AllowedHeaders":["*"],"MaxAgeSeconds":3600}]`

On an open (shared) site, anyone could use up the free allowance with big files, so keep `S3_MAX_MB` modest if the address is public.
A file that is bigger than allowed (a browser that lied about its size) is deleted the next time the site is opened.
