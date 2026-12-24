import { z } from 'zod'
import type { TelerApiClient } from './api'
import { resolveCliOrganizationId, type Output } from './chats'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { dashboardIdSchema, readsDirectSchema } from './dashboard-contract'
import { CommandError, UsageError } from './errors'
import { resourcePath } from './read-resources'

/**
 * A live widget's Live updates, the choices of the app's widget menu. While its dashboard is open,
 * Teler checks the widget's live data every few seconds and reruns the widget when it has new rows:
 * `seconds` lets it rerun each time, an interval at most that often, and `off` leaves it to the
 * dashboard's own refresh. Teler keeps the choice as the widget's `config.liveEvery`, with none
 * for `seconds`. Each rerun is charged like a refresh. A widget that reads a database directly
 * reruns by the clock instead, every five minutes at the soonest.
 */
export const LIVE_UPDATES_CHOICES = ['seconds', '1m', '5m', '15m', '1h', 'off'] as const
type LiveUpdates = (typeof LIVE_UPDATES_CHOICES)[number]
const liveUpdatesSchema = z.enum(LIVE_UPDATES_CHOICES)
const storedChoiceSchema = liveUpdatesSchema.exclude(['seconds'])

export const LIVE_UPDATES_USAGE = `dashboard live-updates <id> <widget-id> ${LIVE_UPDATES_CHOICES.join('|')} [--org <id>] [--json]`

const widgetIdSchema = z.string().regex(/^dwgt_[0-9a-hjkmnp-tv-z]{26}$/)
const liveConfigSchema = z.object({
  live: z.unknown().optional(),
  liveEvery: z.unknown().optional(),
})
const dashboardWidgetsSchema = z.object({
  widgets: z.array(
    z.object({ id: z.string(), config: liveConfigSchema, readsDirect: readsDirectSchema })
  ),
})
const updatedWidgetSchema = z.object({ id: widgetIdSchema, config: liveConfigSchema })

const INTERVAL_WORDS = { '1m': 'minute', '5m': '5 minutes', '15m': '15 minutes', '1h': 'hour' }

/** The choice a stored value means; a value no choice has stops live updates, as in the app. */
function liveUpdatesOf(liveEvery: unknown): LiveUpdates {
  if (liveEvery === undefined || liveEvery === null) return 'seconds'
  const stored = storedChoiceSchema.safeParse(liveEvery)
  return stored.success ? stored.data : 'off'
}

function liveUpdatesWords(choice: LiveUpdates, readsDirect: boolean): string {
  if (choice === 'off') return 'has live updates off: it updates when the dashboard refreshes'
  if (readsDirect) {
    const every = INTERVAL_WORDS[choice === 'seconds' || choice === '1m' ? '5m' : choice]
    return `updates every ${every} while the dashboard is open, using credits each time; it reads a database directly, so Teler can't see when it has new rows`
  }
  const pace =
    choice === 'seconds' ? 'every few seconds' : `at most every ${INTERVAL_WORDS[choice]}`
  return `updates ${pace} while the dashboard is open, when its data has new rows`
}

export async function runDashboardLiveUpdates(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  if (args.length !== 3) throw new UsageError(`Usage: teler ${LIVE_UPDATES_USAGE}`)
  const dashboardId = parseControlInput(dashboardIdSchema, args[0], 'dashboard ID')
  const widgetId = parseControlInput(widgetIdSchema, args[1], 'widget ID')
  const choice = parseControlInput(liveUpdatesSchema, args[2], 'live updates')
  const organizationId = await resolveCliOrganizationId(client, organizationOption)

  // Only a widget Teler made live has live updates: the app offers the menu for no other.
  const board = await client.json(
    `${await resourcePath(client, `dashboard/${dashboardId}`, organizationId)}&include=metadata`,
    dashboardWidgetsSchema
  )
  const widget = board.widgets.find((candidate) => candidate.id === widgetId)
  if (!widget)
    throw new CommandError(
      'WIDGET_NOT_FOUND',
      `${dashboardId} has no widget ${widgetId}.`,
      `Run \`teler dashboard get ${dashboardId} --include metadata\` to see its widgets.`
    )
  if (widget.config.live !== true)
    throw new CommandError(
      'WIDGET_NOT_LIVE',
      `${widgetId} is not a live widget, so it has no live updates to change.`,
      'Teler makes a widget live when it shows what is happening now on a connection with live data; ask for one with `teler send`, naming the dashboard. Change when the dashboard refreshes with `teler dashboard update <id> --refresh-interval <setting>`.'
    )

  const updated = await client.json(
    await resourcePath(client, `dashboard/${dashboardId}/widget/${widgetId}`, organizationId),
    updatedWidgetSchema,
    {
      method: 'PATCH',
      body: JSON.stringify({ config: { liveEvery: choice === 'seconds' ? null : choice } }),
    }
  )
  const saved = liveUpdatesOf(updated.config.liveEvery)
  if (output.json) emitJson(output, { dashboardId, widgetId, liveUpdates: saved })
  else
    output.write(
      `${widgetId} on ${dashboardId} ${liveUpdatesWords(saved, widget.readsDirect ?? false)}\n`
    )
}
