import { describe, expect, it } from 'bun:test'
import { z } from 'zod'
import { parseControlInput } from '../src/control-args'
import { UsageError } from '../src/errors'

const schema = z.strictObject({
  projectId: z.string().regex(/^prj_[0-9a-z]+$/),
  idempotencyKey: z.string().min(16).optional(),
  timeoutSeconds: z.number().int().min(1).max(10).optional(),
  nested: z.object({ size: z.number() }).optional(),
})

function messageOf(
  input: unknown,
  label: string,
  options?: Parameters<typeof parseControlInput>[3]
) {
  try {
    parseControlInput(schema, input, label, options)
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError)
    return (error as Error).message
  }
  throw new Error('expected a UsageError')
}

describe('parseControlInput', () => {
  it('returns the parsed value', () => {
    expect(parseControlInput(schema, { projectId: 'prj_abc' }, 'run options')).toEqual({
      projectId: 'prj_abc',
    })
  })

  it('names the failing option and the reason', () => {
    const message = messageOf({ projectId: 'prj_abc', idempotencyKey: 'short' }, 'run options', {
      flags: { idempotencyKey: '--idempotency-key' },
    })
    expect(message).toBe(
      'Invalid run options: --idempotency-key: Too small: expected string to have >=16 characters'
    )
  })

  it('maps the common fields and never repeats the rejected value', () => {
    const message = messageOf({ projectId: 'sales-reports-secret-value' }, 'run options')
    expect(message).toStartWith('Invalid run options: --project: ')
    expect(message).not.toContain('sales-reports-secret-value')
  })

  it('names a field without a flag by its field name, nested ones by their path', () => {
    expect(messageOf({ projectId: 'prj_abc', timeoutSeconds: 99 }, 'run options')).toBe(
      'Invalid run options: timeoutSeconds: Too big: expected number to be <=10'
    )
    expect(messageOf({ projectId: 'prj_abc', nested: { size: 'x' } }, 'run options')).toContain(
      'nested.size: '
    )
  })

  it('says a missing option is required', () => {
    expect(messageOf({}, 'run options')).toBe('Invalid run options: --project is required')
  })

  it('names every failing option up to three, and counts the rest', () => {
    const wide = z.object({
      a: z.number(),
      b: z.number(),
      c: z.number(),
      d: z.number(),
      e: z.number(),
    })
    expect(() => parseControlInput(wide, {}, 'wide options')).toThrow(
      'Invalid wide options: a is required; b is required; c is required; and 2 more'
    )
  })

  it('gives one reason per option', () => {
    const both = z.object({ amount: z.string().regex(/^\d+$/).min(3) })
    expect(() => parseControlInput(both, { amount: 'x' }, 'run options')).toThrow(
      /^Invalid run options: amount: Invalid string: must match pattern [^;]*$/
    )
  })

  it('adds a hint only when its field failed', () => {
    const options = { hints: { idempotencyKey: 'use 16 or more characters' } }
    expect(
      messageOf({ projectId: 'prj_abc', idempotencyKey: 'x' }, 'run options', options)
    ).toEndWith('; use 16 or more characters')
    expect(messageOf({ projectId: 'nope' }, 'run options', options)).not.toContain(
      'use 16 or more characters'
    )
  })

  it('adds advice for a failure that names no option', () => {
    expect(() =>
      parseControlInput(z.string().min(3), 'x', '--slot', { hint: 'use 3 or more characters' })
    ).toThrow(
      'Invalid --slot: Too small: expected string to have >=3 characters; use 3 or more characters'
    )
  })

  it('keeps a label that names the option itself', () => {
    expect(() => parseControlInput(z.string().min(3), 'x', '--slot')).toThrow(
      'Invalid --slot: Too small: expected string to have >=3 characters'
    )
  })

  it('names a user-supplied key as given, not an inherited property', () => {
    const params = z.record(z.string(), z.number())
    let message = ''
    try {
      parseControlInput(params, { constructor: 'x' }, 'parameters')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toStartWith('Invalid parameters: constructor: ')
    expect(message).not.toContain('function')
  })
})
