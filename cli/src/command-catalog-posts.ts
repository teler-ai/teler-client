import { command, type CliCommand } from './command-entry'
import { POST_PAGE_RULES } from './post-file-schema'

/** A post's copy, page, style and PDF, as its author works with them, for `teler schema`. */
export const POST_COMMANDS: readonly CliCommand[] = [
  command(
    'post.duplicate',
    'post duplicate <post-id> [--title <text>] [--idempotency-key <key>] [--org <id>] [--json]',
    "Make a private copy of a post you wrote, with its page, charts and style. A copy counts toward your plan's posts of the month; the same key again makes no second one, and without a key the CLI makes one and names it when a retry needs it."
  ),
  command(
    'post.pages',
    'post pages <post-id> [--org <id>] [--json]',
    "List the versions Teler keeps of your post's page, newest first: number, report or deck, who made it (agent, editor or markdown) and when."
  ),
  command(
    'post.page',
    'post page <post-id> [<version>] [--output <file.html>] [--org <id>] [--json]',
    "Read your post's page (or an earlier version of it) as the HTML that `page` in post create and post update takes, with the revision an update sends as expectedRevision. --output saves it as a new file."
  ),
  command(
    'post.check',
    'post check <post-id> --page <file.html> [--org <id>] [--json]',
    'Check a page for your post, and list what to change if Teler refuses it. It saves nothing. An update can still be refused for something else, such as a post that changed since or more than 50 charts with those it already has. For a new post, post create checks the page the same way and makes no post when it refuses it.',
    { pageRules: POST_PAGE_RULES }
  ),
  command(
    'post.restore-page',
    'post restore-page <post-id> <version> --yes [--revision <revision>] [--org <id>] [--json]',
    "Bring an earlier version of your post's page back as the newest one, which its readers see at once. The page it replaces stays in the list. With --revision it refuses if the post changed since you read it."
  ),
  command(
    'post.style',
    'post style <post-id> [--org <id>] [--json]',
    "Show which style your post wears: the organization's, none or its own; and the style Files it can wear."
  ),
  command(
    'post.set-style',
    'post set-style <post-id> (--organization | --plain | --style-file <doc-id> | --css-file <file> --name <name>) [--org <id>] [--json]',
    "Change the style your post wears: the organization's, none, a style File's, or the CSS of a local file, which is saved as a style File of yours with that name."
  ),
  command(
    'post.export',
    'post export <post-id> --output <file.pdf> [--language <language>] [--timezone <zone>] [--org <id>] [--json] | post export <post-id> --file <html-request.json> --output <file.pdf> [--org <id>]',
    "Save a post you can open as a PDF that Teler makes; it can take over a minute, and --output must name a new file. --language (en, ca, es, fr, it, de, pt) sets the PDF's own words and does not translate the post; --timezone sets the zone of its dates, this computer's by default. With --file, the PDF is made from the HTML in that JSON file instead, and overwrites an existing --output file."
  ),
]
