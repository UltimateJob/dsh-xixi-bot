/**
 * Plugin-private storage domain declaration.
 *
 * The runtime constructs the domain from this plain spec; `defineDomain` is a
 * type/validation helper and is not required at runtime. Records are validated
 * with zod at the durable boundary.
 */
import { personalSchema } from './personal.js'
import { z } from 'zod'
import { SCHEMA_VERSION } from './constants.js'

/**
 * Durable progress of the one-time move from a listed Bot Session to a hidden
 * one. Each step is written before the side effect it authorizes, so an
 * interrupted run resumes exactly where it stopped and never adopts a Session
 * this plugin did not fork.
 */
const botMigrationSchema = z.object({
  /** Listed Bot Session being replaced. */
  from: z.string(),
  /** Hidden successor, once it has been forked. */
  to: z.string().nullable(),
  /** Last event sequence of `from` the successor inherits through. */
  atSeq: z.number().int().nonnegative(),
  state: z.enum(['archiving', 'archived', 'forked', 'done']),
  /** Workspace registration `from` belonged to, removed once it is empty. */
  workspaceId: z.string().optional(),
})

const botProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatarKey: z.string(),
  presetId: z.string(),
  /** Legacy workspace of a Bot registered before the Bot Session became hidden. */
  workspaceId: z.string().optional(),
  sessionId: z.string(),
  createdAt: z.string(),
  migration: botMigrationSchema.optional(),
})

const timelineEntrySchema = z.object({
  state: z.string(),
  at: z.number(),
})

const taskRecordSchema = z.object({
  schemaVersion: z.number().int(),
  taskId: z.string(),
  sequence: z.number().int(),
  botSessionId: z.string(),
  targetSessionId: z.string(),
  instruction: z.string(),
  state: z.string(),
  messageId: z.string().nullable(),
  senderSessionId: z.string().optional(),
  baselineSeq: z.number().int().nullable(),
  turn: z.number().int().nullable(),
  turnStartSeq: z.number().int().nullable(),
  resultText: z.string().nullable(),
  resultEmpty: z.boolean().nullable(),
  resultTruncated: z.boolean().nullable(),
  failureReason: z.string().nullable(),
  turnEndKind: z.string().nullable(),
  notificationStatus: z.string(),
  notificationMessageId: z.string().nullable(),
  notificationError: z.string().nullable(),
  notificationAttemptedAt: z.number().nullable(),
  timeline: z.array(timelineEntrySchema),
  createdAt: z.number(),
  updatedAt: z.number(),
  dispatchingAt: z.number().nullable(),
  deliveredAt: z.number().nullable(),
  runningAt: z.number().nullable(),
  terminalAt: z.number().nullable(),
})

/** One connector's credentials and the outcome of its last connection test. */
const connectorRecordSchema = z.object({
  id: z.string(),
  config: z.record(z.string(), z.union([z.string(), z.boolean()])),
  status: z.enum(['untested', 'ok', 'error']),
  message: z.string().nullable(),
  updatedAt: z.number(),
})

export const personalBotDomainSpec = {
  name: 'personal_bot',
  version: SCHEMA_VERSION,
  tables: {
    personal: { valueSchema: personalSchema },
    bots: { valueSchema: botProfileSchema },
    tasks: { valueSchema: taskRecordSchema },
    connectors: { valueSchema: connectorRecordSchema },
  },
}

export { botMigrationSchema, botProfileSchema, connectorRecordSchema, taskRecordSchema }
