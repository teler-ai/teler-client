#!/usr/bin/env bun

import { authStatus, login, loginWithDeviceFile, logout } from './auth'
import { respondToApproval } from './approvals'
import { TelerApiClient, type FetchLike } from './api'
import { resolveChatId, resolveTaskId } from './chat-id'
import { markSeenQuietly, sendMessage, watchTask, type TerminalSize } from './chats'
import { runChatCommand } from './chat-command'
import { runAttentionCommand } from './attention-command'
import { assertNoFlags, takeFlag, takeOption, withTimeout } from './command-args'
import {
  createConfiguredCredentialStore,
  resolveCredential,
  type CredentialStore,
  type ResolvedCredential,
} from './credentials'
import { CommandError, jsonError, plainError, UsageError } from './errors'
import { runDataCommand } from './data-command'
import { describeActiveOrganization, runOrgCommand } from './organizations'
import { runAnalysisCommand } from './run-command'
import { runArtifactCommand } from './artifact-command'
import { runSchemaCommand } from './schema-command'
import { runAgentSetupCommand } from './agent-setup'
import { runFileCommand } from './file-command'
import { runUploadCommand } from './upload-command'
import { runSyncCommand } from './sync-command'
import { runLinkCommand } from './link/link-command'
import { runResourceCommand as runReadResourceCommand } from './resource-command'
import { resolveTelerUrl, type TelerUrlEnv } from './url'
import { withAccessToken } from './access-token'
import { parseResourceCommand, type ResourceKind } from './resource-options'
import { runResourceCommand } from './resources'
import { runDashboardCommand } from './dashboard-command'
import { runScheduleCommand } from './schedule-command'
import { runAgentOwnerCommand } from './agent-owner-command'
import { runAsksCommand } from './asks-command'
import { runAccessRequestsCommand } from './access-requests-command'
import { runMembersCommand } from './members-command'
import { runMemoryMoveCommand } from './memory-command'
import { runConnectorCommand } from './connector-command'
import { runUpkeepCommand } from './upkeep-command'
import type { ReadStdin } from './connector-secret'
import { steerTurn } from './steer'
import { syncInstalledSkills } from './skill-sync'
import { runSkillPullCommand } from './skill-pull'
import { stdoutTerminal } from './stdout-terminal'
import { runUpdateCommand } from './update'
import { startUpdateNotice } from './update-check'
import { writeInfo } from './usage'

interface MainDeps {
  env?: NodeJS.ProcessEnv & TelerUrlEnv
  fetch?: FetchLike
  store?: CredentialStore
  createStore?: () => CredentialStore
  writeOut?: (text: string) => void
  writeErr?: (text: string) => void
  terminal?: () => TerminalSize | undefined
  /** Standard input, for a secret read with `-`. */
  readStdin?: ReadStdin
}

async function requireCredential(
  store: CredentialStore,
  origin: string,
  env: NodeJS.ProcessEnv
): Promise<ResolvedCredential> {
  const credential = await resolveCredential(store, origin, env)
  if (!credential) throw new UsageError('Not authenticated. Run `teler auth login`.')
  return credential
}

export async function main(argv: readonly string[], deps: MainDeps = {}): Promise<number> {
  const args = [...argv]
  const writeOut = deps.writeOut ?? ((text) => process.stdout.write(text))
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text))
  const json = takeFlag(args, '--json')
  try {
    if (writeInfo(args, json, writeOut)) return 0
    const metadataOnly = takeFlag(args, '--metadata-only')
    if (metadataOnly && !json) {
      throw new UsageError('--metadata-only requires --json')
    }
    const [group, action] = args.splice(0, 2)
    if (runSchemaCommand(group, action, args, { json, metadataOnly, write: writeOut })) return 0
    const localOutput = { json, metadataOnly, write: writeOut }
    if (await runAgentSetupCommand(group, action, args, localOutput, deps.env ?? process.env))
      return 0
    if (group === 'update')
      return await runUpdateCommand(action, args, { json, write: writeOut }, { fetch: deps.fetch })
    const env = deps.env ?? process.env
    const baseUrl = resolveTelerUrl(env)
    const fetchImpl = withAccessToken(env, deps.fetch)
    const supportsMetadataOnly = group === 'send' || (group === 'task' && action === 'watch')
    if (metadataOnly && !supportsMetadataOnly) {
      throw new UsageError('--metadata-only is only valid for send and task watch')
    }

    if (group === 'sync') {
      await runSyncCommand({ json, metadataOnly, write: writeOut }, action, args, {
        env,
        store: deps.store,
        fetch: fetchImpl,
      })
      return 0
    }

    // Teler Link uses its own pairing, not the CLI sign-in.
    if (group === 'link') {
      return await runLinkCommand(action, args, localOutput, {
        env,
        store: deps.store ?? (deps.createStore ?? (() => createConfiguredCredentialStore(env)))(),
        fetch: fetchImpl,
      })
    }

    if (group === 'auth' && action === 'login') {
      const deviceFile = takeOption(args, '--device-file')
      assertNoFlags(args)
      if (args.length > 0) {
        throw new UsageError('Usage: teler auth login [--device-file <absolute-path>]')
      }
      const store =
        deps.store ?? (deps.createStore ?? (() => createConfiguredCredentialStore(env)))()
      // A host that cannot keep the sign-in hears so before anyone approves it in a browser;
      // an unreadable earlier sign-in is replaced by this one.
      await store.get(baseUrl.origin).catch((error: unknown) => {
        if (error instanceof CommandError && error.code === 'CREDENTIAL_STORE_UNAVAILABLE')
          throw error
        return null
      })
      if (deviceFile) {
        await loginWithDeviceFile(baseUrl, deviceFile, {
          store,
          write: writeOut,
          fetch: fetchImpl,
        })
      } else {
        await login(baseUrl, { store, write: writeOut, fetch: fetchImpl })
      }
      if (!json)
        writeOut('Tip: run `teler agent setup` to teach Claude Code and Codex to use Teler.\n')
      return 0
    }

    const environmentToken = env.TELER_TOKEN?.trim()
    const store =
      deps.store ??
      (environmentToken
        ? { get: async () => null, set: async () => undefined, delete: async () => undefined }
        : (deps.createStore ?? (() => createConfiguredCredentialStore(env)))())
    const credential = await requireCredential(store, baseUrl.origin, env)
    const token = credential.token
    if (group === 'auth' && action === 'status') {
      assertNoFlags(args)
      if (args.length > 0) throw new UsageError('Usage: teler auth status')
      const status = await authStatus(baseUrl, token, fetchImpl, { includeOrganizations: true })
      const organization = describeActiveOrganization(status)
      writeOut(
        json
          ? `${JSON.stringify(status)}\n`
          : `Authenticated as ${status.user.name ?? status.user.id} on ${baseUrl.origin}.\n` +
              (organization ? `Organization: ${organization}\n` : '')
      )
      return 0
    }
    if (group === 'auth' && action === 'logout') {
      assertNoFlags(args)
      if (args.length > 0) throw new UsageError('Usage: teler auth logout')
      await logout(baseUrl, token, store, {
        deleteStoredCredential: credential.source === 'store',
        fetch: fetchImpl,
      })
      writeOut(`Logged out from ${baseUrl.origin}.\n`)
      return 0
    }

    const client = new TelerApiClient(baseUrl, token, fetchImpl)
    const terminal = deps.terminal ?? (deps.writeOut ? undefined : stdoutTerminal)
    const output = { json, metadataOnly, write: writeOut, terminal }
    if (await runUpkeepCommand(group, action, args, client, output)) return 0
    if (await runAttentionCommand(group, action, args, client, output)) return 0
    if (await runAgentOwnerCommand(group, action, args, client, output)) return 0
    if (await runAsksCommand(group, action, args, client, output)) return 0
    if (await runAccessRequestsCommand(group, action, args, client, output)) return 0
    if (await runAnalysisCommand(group, action, args, client, output)) return 0
    if (await runArtifactCommand(group, action, args, client, output)) return 0
    if (await runDataCommand(group, action, args, client, output)) return 0
    if (await runOrgCommand(group, action, args, client, output)) return 0
    if (await runMembersCommand(group, action, args, client, output)) return 0
    if (await runConnectorCommand(group, action, args, client, output, deps.readStdin)) return 0
    if (group === 'files') {
      await runFileCommand(client, output, action, args)
      return 0
    }
    if (group === 'upload') {
      args.unshift(action ?? '')
      await runUploadCommand(client, output, args)
      return 0
    }
    if (
      group === 'dashboard' &&
      (action === 'add-widget' ||
        action === 'archive' ||
        action === 'approve-refresh' ||
        action === 'live-updates' ||
        ((action === 'create' || action === 'update') && !args.includes('--file')))
    ) {
      await runDashboardCommand(client, output, action, args)
      return 0
    }
    if (group === 'schedule') {
      await runScheduleCommand(client, output, action, args)
      return 0
    }
    if (await runReadResourceCommand(group, action, args, client, output)) return 0
    if (await runSkillPullCommand(group, action, args, client, output)) return 0
    if (await runMemoryMoveCommand(group, action, args, client, output)) return 0
    if (group === 'skill' || group === 'memory' || group === 'agent') {
      const command = await parseResourceCommand(group as ResourceKind, action, args)
      await runResourceCommand(client, output, command)
      return 0
    }
    if (await runChatCommand(group, action, args, client, output)) return 0
    if (group === 'task' && action === 'watch') {
      const timeout = takeOption(args, '--timeout')
      assertNoFlags(args)
      if (args.length !== 2) {
        throw new UsageError('Usage: teler task watch <chat-id-or-url> <task-id>')
      }
      const watchedChatId = resolveChatId(args[0] ?? '')
      await withTimeout(timeout, async (signal) => {
        await watchTask(client, output, watchedChatId, resolveTaskId(args[1] ?? ''), signal)
        await markSeenQuietly(client, output, watchedChatId, signal)
      })
      return 0
    }
    if (group === 'approval' && action === 'respond') {
      const organizationId = takeOption(args, '--org')
      const allow = takeFlag(args, '--allow')
      const deny = takeFlag(args, '--deny')
      const wait = takeFlag(args, '--wait')
      const timeout = takeOption(args, '--timeout')
      assertNoFlags(args)
      if (allow === deny) {
        throw new UsageError('teler approval respond requires exactly one of --allow or --deny')
      }
      if (args.length !== 2) {
        throw new UsageError(
          'Usage: teler approval respond <chat-id-or-url> <approval-id> (--allow | --deny)'
        )
      }
      await withTimeout(timeout, async (signal) =>
        respondToApproval(client, output, {
          chatId: resolveChatId(args[0] ?? ''),
          approvalId: args[1] ?? '',
          organizationId,
          approved: allow,
          wait,
          signal,
        })
      )
      return 0
    }
    if (group === 'steer') {
      args.unshift(action ?? '')
      const timeout = takeOption(args, '--timeout')
      assertNoFlags(args)
      if (args.length !== 2 || !args[1]) {
        throw new UsageError('Usage: teler steer <chat-id-or-url> "message"')
      }
      const [chatReference, message] = args as [string, string]
      await withTimeout(timeout, async (signal) =>
        steerTurn(client, output, { chatId: resolveChatId(chatReference), message, signal })
      )
      return 0
    }
    if (group === 'send') {
      args.unshift(action ?? '')
      const chatReference = takeOption(args, '--chat')
      const newChat = takeFlag(args, '--new')
      const organizationId = takeOption(args, '--org')
      const title = takeOption(args, '--title')
      const projectId = takeOption(args, '--project')
      const onlyMine = takeFlag(args, '--private')
      const shared = takeFlag(args, '--shared')
      const modelSetRaw = takeOption(args, '--model-set')
      // Teler no longer has a separate deep mode; the flag is accepted for one release.
      if (takeFlag(args, '--deep'))
        writeErr('teler: --deep is deprecated and has no effect; it will be removed.\n')
      const wait = takeFlag(args, '--wait')
      const timeout = takeOption(args, '--timeout')
      assertNoFlags(args)
      if (newChat === Boolean(chatReference)) {
        throw new UsageError('teler send requires exactly one of --chat or --new')
      }
      if (title && !newChat) throw new UsageError('--title is only valid with --new')
      if (projectId !== undefined && !newChat)
        throw new UsageError('--project is only valid with --new')
      if ((onlyMine || shared) && !newChat)
        throw new UsageError('--private and --shared are only valid with --new')
      if (onlyMine && shared) throw new UsageError('Use --private or --shared, not both')
      if (args.length !== 1 || !args[0]) throw new UsageError('teler send requires one message')
      if (modelSetRaw !== undefined && modelSetRaw !== 'lite' && modelSetRaw !== 'pro') {
        throw new UsageError('--model-set must be lite or pro')
      }
      await withTimeout(timeout, async (signal) =>
        sendMessage(client, output, {
          chatId: chatReference ? resolveChatId(chatReference) : undefined,
          newChat,
          organizationId,
          title,
          projectId,
          scope: onlyMine ? 'personal' : shared ? 'organization' : undefined,
          modelSet: modelSetRaw,
          wait,
          message: args[0],
          signal,
        })
      )
      return 0
    }

    throw new UsageError('Unknown command. Run `teler --help`.')
  } catch (error) {
    writeErr(json ? `${JSON.stringify(jsonError(error))}\n` : plainError(error))
    return error instanceof UsageError ? 2 : 1
  }
}

if (import.meta.main) {
  await syncInstalledSkills(process.argv.slice(2), { env: process.env }, (text) =>
    process.stderr.write(text)
  )
  const notice = startUpdateNotice(process.argv.slice(2), { env: process.env })
  process.exitCode = await main(process.argv.slice(2))
  await notice.finish((text) => process.stderr.write(text))
}
