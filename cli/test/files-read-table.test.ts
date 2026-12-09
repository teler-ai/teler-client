import { describe, expect, it } from 'bun:test'
import { TelerApiClient } from '../src/api'
import { readFiles } from '../src/files'

const tableHint =
  "A table, not a document: files read returns no rows for it. Find it with `teler data list --project <project-id> --query 'sales 2026'`, then read it with `teler data describe <ref> --project <project-id>` or `teler data query`."

function client(items: unknown[]) {
  return new TelerApiClient(new URL('https://app.teler.example'), 'token', async (url) =>
    new URL(url).pathname === '/api/files/read'
      ? Response.json({ items })
      : Response.json({ activeOrganizationId: 'org_test' })
  )
}

function sink(json: boolean) {
  let text = ''
  return {
    target: { json, metadataOnly: false, write: (value: string) => void (text += value) },
    text: () => text,
  }
}

const table = {
  kind: 'table',
  type: 'tabular-csv',
  path: '/organization/sales 2026.csv',
  scope: 'organization',
  name: 'sales 2026.csv',
}

describe('teler files read on a table', () => {
  it('says it is a table and how to read it, instead of printing nothing', async () => {
    const out = sink(false)
    await readFiles(client([table]), out.target, { paths: [table.path] })
    expect(out.text()).toBe(`${table.path}\n${tableHint}\n`)
  })

  it('adds the same hint to the table in --json', async () => {
    const out = sink(true)
    await readFiles(client([table, { ...table, text: '' }]), out.target, {
      paths: [table.path, table.path],
    })
    const parsed = JSON.parse(out.text()) as { items: Record<string, unknown>[] }
    expect(parsed.items[0]).toEqual({ ...table, hint: tableHint })
    expect(parsed.items[1]).toEqual({ ...table, text: '', hint: tableHint })
  })

  it('prints a table text Teler does return, and leaves documents alone', async () => {
    const out = sink(false)
    const document = { ...table, kind: 'text', type: 'pdf', path: '/organization/a.pdf' }
    await readFiles(client([{ ...table, text: '| a |\n| 1 |' }, document]), out.target, {
      paths: [table.path, document.path],
    })
    expect(out.text()).toBe(`${table.path}\n| a |\n| 1 |\n${document.path}\n(no text content)\n`)
  })

  it("prints a document's text even when Teler sends a field named hint", async () => {
    const out = sink(false)
    const document = {
      ...table,
      kind: 'text',
      type: 'md',
      path: '/organization/a.md',
      text: 'Hello',
      hint: 'server words',
    }
    await readFiles(client([document]), out.target, { paths: [document.path] })
    expect(out.text()).toBe(`${document.path}\nHello\n`)
  })

  it('quotes a name for the shell so nothing in it expands', async () => {
    const out = sink(false)
    const odd = { ...table, name: "it's $(x) `y`.csv", path: '/organization/odd.csv' }
    await readFiles(client([odd]), out.target, { paths: [odd.path] })
    expect(out.text()).toContain(`--query 'it'\\''s $(x) \`y\`'\``)
  })
})
