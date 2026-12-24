import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput, parseControlJson } from './control-args'
import {
  addDashboardWidgetSchema,
  createDashboardSchema,
  dashboardIdSchema,
  dashboardMutationResponseSchema,
  dashboardRefreshApprovalSchema,
  followBinding,
  followDashboardWidgetSchema,
  followFieldsProblem,
  followMutationResponseSchema,
  REFRESH_CHOICES,
  refreshIntervalSchema,
  updatedDashboardSchema,
  widgetMutationResponseSchema,
} from './dashboard-contract'
import { takeApprovedCapabilities } from './capability-approval'
import { runDashboardLiveUpdates } from './dashboard-live-updates'
import { UsageError } from './errors'
import { lazy, resolveProjectReference } from './project-reference'

const REFRESH_USAGE = `--refresh-interval ${REFRESH_CHOICES.join('|')}`
const KEY_FLAGS = { idempotencyKey: '--idempotency-key' }
const FOLLOW_USAGE =
  'dashboard add-widget <id> --schedule <id> --slot <slot> --chart line|bar|scatter|pie|table|number [--x <column>] [--y <column>] [--color <column>] [--title <title>] [--idempotency-key <key>] [--org <id>] [--json]'

function takeRefreshSetting(args: string[]) {
  const value = takeOption(args, '--refresh-interval')
  if (value === undefined) return undefined
  return parseControlInput(refreshIntervalSchema, value, '--refresh-interval')
}

/**
 * When a dashboard refreshes, in words. Where a widget `readsDirect`ly from a database, on_change
 * reruns that widget by the clock: Teler keeps no copy there that would show a change.
 */
function refreshWords(setting: string, readsDirect: boolean): string {
  if (setting === 'manual') return 'refreshes only when asked'
  if (setting === 'on_change' && readsDirect)
    return "refreshes when its data changes, and up to once an hour the charts that read a database directly, where Teler can't see changes; each refresh uses credits"
  if (setting === 'on_change') return 'refreshes when its data changes'
  return `refreshes every ${setting}`
}

export async function runDashboardCommand(
  client: TelerApiClient,
  output: Output,
  action: string | undefined,
  args: string[]
): Promise<void> {
  if (action === 'create') {
    const refreshInterval = takeRefreshSetting(args)
    const organizationOption = takeOption(args, '--org')
    const organization = lazy(() => resolveOrganizationId(client, organizationOption))
    const projectId = await resolveProjectReference(
      client,
      takeOption(args, '--project'),
      organization
    )
    const input = parseControlInput(
      createDashboardSchema,
      {
        organizationId: organizationOption,
        projectId,
        name: takeOption(args, '--name'),
        description: takeOption(args, '--description'),
        visibility: takeOption(args, '--visibility'),
        refreshInterval,
      },
      'dashboard create options',
      {
        flags: {
          name: '--name',
          description: '--description',
          visibility: '--visibility',
          refreshInterval: '--refresh-interval',
        },
      }
    )
    assertNoFlags(args)
    if (args.length) throw new UsageError('Usage: teler dashboard create --name <name> [options]')
    const organizationId = await organization()
    const result = await client.json('/api/dashboard', dashboardMutationResponseSchema, {
      method: 'POST',
      body: JSON.stringify({ ...input, organizationId }),
    })
    if (output.json) emitJson(output, result)
    else output.write(`Created ${result.dashboardId}: ${result.name}\n`)
    return
  }
  if (action === 'add-widget' && args.includes('--schedule')) {
    const input = parseControlInput(
      followDashboardWidgetSchema,
      {
        scheduleId: takeOption(args, '--schedule'),
        slot: takeOption(args, '--slot'),
        chart: takeOption(args, '--chart'),
        x: takeOption(args, '--x'),
        y: takeOption(args, '--y'),
        color: takeOption(args, '--color'),
        title: takeOption(args, '--title'),
        idempotencyKey: takeOption(args, '--idempotency-key'),
      },
      'dashboard follow options',
      {
        flags: {
          ...KEY_FLAGS,
          scheduleId: '--schedule',
          slot: '--slot',
          chart: '--chart',
          x: '--x',
          y: '--y',
          color: '--color',
          title: '--title',
        },
      }
    )
    const problem = followFieldsProblem(input)
    if (problem) throw new UsageError(problem)
    const organizationId = await resolveOrganizationId(client, takeOption(args, '--org'))
    assertNoFlags(args)
    if (args.length !== 1) throw new UsageError(`Usage: teler ${FOLLOW_USAGE}`)
    const dashboardId = parseControlInput(dashboardIdSchema, args[0], 'dashboard ID')
    const result = await client.json('/api/dashboard-follows', followMutationResponseSchema, {
      method: 'POST',
      body: JSON.stringify({
        organizationId,
        scheduleId: input.scheduleId,
        dashboardId,
        binding: followBinding(input),
        title: input.title ?? input.slot,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      }),
    })
    if (output.json) emitJson(output, result)
    else
      output.write(
        `Added ${result.widgetId} to ${result.dashboardId}; each successful run of the schedule redraws it\n`
      )
    return
  }
  if (action === 'add-widget') {
    const input = parseControlInput(
      addDashboardWidgetSchema,
      {
        artifactId: takeOption(args, '--artifact'),
        position: parseControlJson(takeOption(args, '--position'), '--position'),
        idempotencyKey: takeOption(args, '--idempotency-key'),
      },
      'dashboard widget options',
      { flags: { ...KEY_FLAGS, artifactId: '--artifact', position: '--position' } }
    )
    assertNoFlags(args)
    if (args.length !== 1) throw new UsageError('Usage: teler dashboard add-widget <id> [options]')
    const id = parseControlInput(dashboardIdSchema, args[0], 'dashboard ID')
    const result = await client.json(`/api/dashboard/${id}/widget`, widgetMutationResponseSchema, {
      method: 'POST',
      body: JSON.stringify(input),
    })
    if (output.json) emitJson(output, result)
    else output.write(`Added ${result.widgetId} to ${result.dashboardId}\n`)
    return
  }
  if (action === 'update') {
    const refreshInterval = takeRefreshSetting(args)
    assertNoFlags(args)
    if (args.length !== 1 || refreshInterval === undefined)
      throw new UsageError(`Usage: teler dashboard update <id> ${REFRESH_USAGE}`)
    const id = parseControlInput(dashboardIdSchema, args[0], 'dashboard ID')
    const { dashboard, readsDirect } = await client.json(
      `/api/dashboard/${id}`,
      updatedDashboardSchema,
      { method: 'PATCH', body: JSON.stringify({ refreshInterval }) }
    )
    if (output.json) emitJson(output, dashboard)
    else
      output.write(
        `Updated ${dashboard.dashboardId}: ${refreshWords(dashboard.refreshInterval, readsDirect)}\n`
      )
    return
  }
  if (action === 'live-updates') return runDashboardLiveUpdates(client, output, args)
  if (action === 'archive') {
    const confirmed = takeFlag(args, '--yes')
    assertNoFlags(args)
    if (!confirmed) throw new UsageError('Dashboard archive requires --yes')
    if (args.length !== 1) throw new UsageError('Usage: teler dashboard archive <id> --yes')
    const id = parseControlInput(dashboardIdSchema, args[0], 'dashboard ID')
    await client.request(`/api/dashboard/${id}`, { method: 'DELETE' })
    if (output.json) emitJson(output, { archived: true, dashboardId: id })
    else output.write(`Archived ${id}\n`)
    return
  }
  if (action === 'approve-refresh') {
    const approved = takeApprovedCapabilities(args)
    assertNoFlags(args)
    if (args.length !== 1) {
      throw new UsageError(
        'Usage: teler dashboard approve-refresh <id> [--approve <capability,...>]'
      )
    }
    const id = parseControlInput(dashboardIdSchema, args[0], 'dashboard ID')
    const result = await client.json(
      `/api/dashboard/${id}/approve-refresh`,
      dashboardRefreshApprovalSchema,
      { method: 'POST', body: JSON.stringify({ approvedCapabilities: approved ?? [] }) }
    )
    if (output.json) emitJson(output, result)
    else {
      output.write(`Approved refreshes of ${result.dashboardId}\n`)
      if (result.notApproved.length > 0) {
        const left = result.notApproved.join(',')
        output.write(
          `Not approved, so refreshes cannot use them: ${left}. ` +
            `Re-run with --approve ${left} to allow them.\n`
        )
      }
    }
    return
  }
  throw new UsageError(
    'Unknown dashboard command. Use list, get, create, add-widget, update, live-updates, approve-refresh or archive.'
  )
}
