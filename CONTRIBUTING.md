# Contributing to KindleOS Website

Ideas, bug reports and code are welcome. This is a small personal project, so one thing up front:

**The maintainer (@alaaabukhamseen) decides what goes in.** Every suggestion and every pull request gets a yes or a no, and a "no" is
not personal. It usually means the change does not fit the project, is too big to keep safe, or I cannot test it. Nothing is merged
without my approval, and you do not need to ask for permission to suggest something.

This website is the control page for [KindleOS](https://github.com/alaaabukhamseen/kindleos), the Kindle side. Ideas about what the
Kindle does belong in that repository; ideas about this website (upload, notes, settings, sync) belong here.

## Suggest an idea or report a bug

Open an [issue](https://github.com/alaaabukhamseen/kindleos-website/issues/new/choose). There is a form for each.

- **Idea:** say what you want to do from the website and why. A picture or sketch helps.
- **Bug:** say what you did, what you expected and what happened, plus your browser. **Never paste passwords, your site address,
  tokens or private files.**

## Add something yourself

1. **Open an issue first** for anything bigger than a small fix, and wait for a "yes, go ahead".
2. Fork the repository, make your change on a branch, and open a pull request.
3. Keep it to **one thing per pull request**.

## The rules

A pull request is accepted only when all of this holds:

- **The tests pass.** Run `npm install` once, then `npm test`. New logic comes with a test. If you change `client/`, run
  `npm run build:client` and commit the rebuilt `public/app.js`.
- **No private information, and no secrets in the code.** Passwords and tokens come only from environment variables
  (`LIBRARY_PASSWORD`, `LIBRARY_DEVICE_PASSWORD`, the blob token). Never commit a `.env` file, a real site address or real data.
- **Safe by default.** No tracking, no analytics, no third-party scripts or fonts loaded by the page, and nothing that sends data
  anywhere except the site's own storage. Everything coming in (uploads, file names, notes, settings, reports from the Kindle) is
  checked before it is stored or served.
- **Security files get extra scrutiny.** Changes to `lib/auth.js`, `lib/http.js`, `lib/store.js`, `lib/updates.js`, `api/upload.js`,
  `api/delete.js`, `api/file.js`, `api/sync.js` and `vercel.json` need an issue and a clear reason first. I may refuse them even if
  they work.
- **The settings list must match the Kindle.** `lib/settings-schema.json` has to stay identical to the copy in the KindleOS
  repository (`kindleos.koplugin/kindleos/settings_schema.json`). A change to it means a pull request in both repositories.
- **Small.** Few dependencies. Ask before adding one; the current ones are listed in `package.json`.
- **Works on a phone.** Pages must be usable at phone width.
- **Honest descriptions.** In the pull request, say what you tested and how.
- **License.** By sending a pull request you agree your work is released under the project's [MIT license](LICENSE).

## What happens next

I read it, and I may ask for changes. Then I say **yes** (merge) or **no** (closed, with a short reason). I do not promise a reply
time. Only I deploy the site.

Be kind. Rude or spammy issues and pull requests are closed without reply.
