# Posts

A post is a written report or a deck with its charts, shared in the organization's feed.

## Write one

- Easiest: ask Teler's analyst in the chat that has the results, for example
  `teler send --chat <chat-id> --wait --json "Write a post about this analysis."`, or turn a
  dashboard into a post with `teler dashboard create-post <dashboard-id> --json`.
- Your own text or page: `teler post create --file post.json --json` with
  `{"chatId":"<chat-id>","title":"…","content":"<Markdown>","artifactIds":["<artifact-id>"]}`.
  Send `page` (HTML) instead of `content` for a page you designed yourself. Read
  `teler schema post.create --json` first: its `pageRules` say what a page may hold.
- A post belongs to a chat and shows only that chat's charts. To start from nothing:
  `teler chat create --project <id|slug> --title "…" --json` (private, no credits), then
  `teler artifact create --chat <chat-id> …` for each chart, then `post create` with that `chatId`.
- Without charts, `teler post create --file post.json --project <id|slug> --json` and no `chatId`
  makes the private chat itself (`createdChat` in the answer). If the post is refused, the error
  names the empty chat that is left: reuse it as `chatId`, or delete it. With `POST_UNCERTAIN` the
  post may exist: look with the `teler post list` of the hint before you try again.
- `teler post duplicate <post-id> --title "…" --json` makes a private copy of the person's own
  post. It counts toward the plan's posts of the month; `filesNotCopied` says what is missing.
- Read them with `post list|get` and `post comments <post-id>`; `post delete <post-id> --yes`
  deletes one.

## Change its page

A post is a designed page, so change the page and never send new Markdown for it: `content` is
refused (`POST_IS_PAGE`), except on a post made from Markdown.

```sh
teler post page <post-id> --output page.html --json    # keep "revision" from the answer
jq -n --rawfile page page.html --arg revision "<revision>" \
  '{page: $page, expectedRevision: $revision}' > update.json
teler post update <post-id> --file update.json --json
```

- Start from `post page`, not from the `page` in `post get`: that is the stored form, and sending
  its `html` back loses the CSS and the speaker notes, or is refused.
- Keep each chart's `data-artifact` and, on slides, `<aside data-notes>`. A chart that a new page no
  longer shows leaves the post.
- `teler post check <post-id> --page page.html --json` tells whether Teler takes the page, and
  saves nothing. With `CLI_NOT_ALLOWED`, just update: a refused page is not saved either.
- `INVALID_PAGE`: nothing was saved. The error's `issues` (`code`, `message`, `path`) say what to
  change; fix all of them and send the page again.
- `CONFLICT`: someone changed the post since. Read the page again and redo the change on it; never
  just retry with the new revision.

Earlier versions:

```sh
teler post pages <post-id> --json                      # up to 30, newest first
teler post page <post-id> <version> --json
teler post restore-page <post-id> <version> --revision <revision> --yes --json
```

Restoring writes that version again as the newest. Readers of a shared post see it at once, so do
it only when the person asks. It can be undone: the page it replaced stays in the list.

## Style

`teler post style <post-id> --json` says what the post wears (`choice`) and lists the style `files`
it can wear. `teler post set-style <post-id>` takes one of `--organization`, `--plain` (no style),
`--style-file <doc-id>`, or `--css-file <file.css> --name <name>`, which saves the CSS as a new style
File of the person. Only when the post wears its own style (`choice` is `own`), and that is a
personal style File of the person's, does the same name change that File instead. CSS a post
can't use changes nothing: `POST_STYLE_REFUSED`, with `issues`.

## PDF

`teler post export <post-id> --output post.pdf --json` saves any post the person can open. It can
take over a minute, and this form never replaces a file; with `--file <html-request.json>` the PDF is
made from that HTML instead, and overwrites an existing `--output` file. `--language` sets only the
PDF's own words, not the text of the post. For `PDF_RENDERER_BUSY`, wait `retryAfterMs` and repeat.

## Translate

`teler post translate <post-id> --languages fr,de --json` translates your saved post into other
languages (`en`, `ca`, `es`, `fr`, `it`, `de`, `pt`); each language costs credits. Its result
lists `translated`, `failed` (with a code), `already` (the post was already in that language,
which is now its main one; do not retry) and `skipped` (its main language).

`CLI_NOT_ALLOWED` means the Teler server is too old for a command here: the person can do it in
the Teler app.
