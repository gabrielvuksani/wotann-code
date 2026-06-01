// AUTO-GENERATED from src/daemon/rpc-protocol.json.
// Run: npm run rpc:generate

import { z } from "zod";

export const RPC_PROTOCOL_VERSION = 2 as const;

export const RPC_JSONRPC_VERSION = "2.0" as const;

export const RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS = [
  "pair",
  "pair.offer",
  "pair.local",
  "security.keyExchange",
  "ping"
] as const;

export type RpcCompanionBootstrapExemptMethod =
  (typeof RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS)[number];

export const RPC_COMPANION_STREAM_EVENTS = [
  "stream.text",
  "stream.thinking",
  "stream.tool_use",
  "stream.done",
  "stream.error"
] as const;

export type RpcCompanionStreamEvent = (typeof RPC_COMPANION_STREAM_EVENTS)[number];

export const RPC_SHARED_SCHEMA_NAMES = [
  "BoundedTextPreview",
  "CompanionEventProjection",
  "CompanionSessionProjection",
  "RelayEnvelope",
  "SessionApprovalProjection",
  "SessionCostProjection",
  "SessionProgressProjection",
  "SessionProviderRef",
  "SessionSurfacePresence",
  "SessionVerificationProjection"
] as const;

export type RpcSharedSchemaName = (typeof RPC_SHARED_SCHEMA_NAMES)[number];

export const RPC_COMPANION_METHODS = [
  "auth.handshake",
  "auth.rotate",
  "pair.local",
  "security.keyExchange"
] as const;

export type RpcCompanionMethod = (typeof RPC_COMPANION_METHODS)[number];

export const RPC_DAEMON_METHODS = [
  "agent.run",
  "agentless.cancel",
  "agentless.run",
  "agents.cancel",
  "agents.hierarchy",
  "agents.kill",
  "agents.list",
  "agents.spawn",
  "agents.status",
  "agents.submit",
  "ambient.status",
  "amplifier.config.recommend",
  "approvals.decide",
  "approvals.pending",
  "approvals.subscribe",
  "architect",
  "arena.run",
  "attest.genkey",
  "attest.sign",
  "attest.verify",
  "audit.query",
  "auth.anthropic-login",
  "auth.codex-login",
  "auth.detect-existing",
  "auth.handshake",
  "auth.import-codex",
  "automations.create",
  "automations.delete",
  "automations.list",
  "automations.update",
  "autonomous.cancel",
  "autonomous.run",
  "benchmark.best",
  "benchmark.history",
  "blocks.append",
  "blocks.clear",
  "blocks.get",
  "blocks.kinds",
  "blocks.list",
  "blocks.render",
  "blocks.set",
  "briefing.daily",
  "build.annotate",
  "build.cancel",
  "build.run",
  "build.status",
  "canary.captureBaseline",
  "carplay.dispatch",
  "carplay.parseVoice",
  "carplay.templates",
  "carplay.voice.subscribe",
  "channels.policy.add",
  "channels.policy.list",
  "channels.policy.remove",
  "channels.start",
  "channels.status",
  "channels.stop",
  "chat.send",
  "clipboard.consume",
  "clipboard.history",
  "clipboard.inject",
  "clipboard.read",
  "clipboard.share",
  "companion.devices",
  "companion.pairing",
  "companion.remote.clear",
  "companion.remote.configure",
  "companion.remote.status",
  "companion.session.end",
  "companion.sessions",
  "companion.unpair",
  "composer.apply",
  "computer.driver.execute",
  "computer.session.acceptHandoff",
  "computer.session.approve",
  "computer.session.claim",
  "computer.session.close",
  "computer.session.create",
  "computer.session.expireHandoff",
  "computer.session.handoff",
  "computer.session.list",
  "computer.session.release",
  "computer.session.requestApproval",
  "computer.session.safeStep",
  "computer.session.step",
  "computer.session.stream",
  "config.get",
  "config.set",
  "config.sync",
  "connectors.list",
  "connectors.save_config",
  "connectors.test",
  "connectors.webhook.start",
  "connectors.webhook.stats",
  "connectors.webhook.stop",
  "context.info",
  "context.pressure",
  "continuity.frame",
  "continuity.photo",
  "conversations.list",
  "cost.arbitrage",
  "cost.current",
  "cost.details",
  "cost.snapshot",
  "council",
  "creations.delete",
  "creations.get",
  "creations.list",
  "creations.save",
  "creations.watch",
  "crew.assemble",
  "cron.add",
  "cron.list",
  "cron.remove",
  "cron.setEnabled",
  "crossdevice.context",
  "cursor.emit",
  "cursor.stream",
  "cursor.subscribe",
  "dag.runDag",
  "decisions.list",
  "decisions.record",
  "delivery.acknowledge",
  "delivery.notify",
  "delivery.pending",
  "delivery.subscribe",
  "deploy.run",
  "deploy.targets",
  "device.registerAPNsToken",
  "doc.parseDocx",
  "doc.parseXlsx",
  "doctor",
  "dream",
  "effort.classify",
  "enhance",
  "episodes.complete",
  "episodes.get",
  "episodes.list",
  "episodes.patterns",
  "episodes.recall",
  "episodes.recordEvent",
  "episodes.start",
  "execute",
  "exploit.run.start",
  "exploit.runs.list",
  "file.get",
  "file.list",
  "file.receive",
  "file.send",
  "file.write",
  "files.hotspots",
  "files.search",
  "fleet.list",
  "fleet.summary",
  "fleet.watch",
  "flow.insights",
  "flow.runLoop",
  "flow.runParallel",
  "flow.runSequential",
  "gdpr.delete",
  "gdpr.export",
  "git.branches",
  "git.diff",
  "git.log",
  "git.status",
  "handoffs.execute",
  "health.report",
  "hooks.list",
  "hooks.setProfile",
  "idle.status",
  "ingest.capabilities",
  "inspect.path",
  "intelligence.devSearch",
  "intelligence.extractActionItems",
  "intelligence.followUpChips",
  "intelligence.ingestNotes",
  "intelligence.multimodalExtract",
  "intelligence.outlineCode",
  "live.activity.subscribe",
  "liveActivity.pending",
  "liveActivity.step",
  "liveActivity.subscribe",
  "lsp.completion",
  "lsp.definition",
  "lsp.hover",
  "lsp.symbols",
  "manifest.render",
  "mcp.add",
  "mcp.list",
  "mcp.toggle",
  "meet.summarize",
  "mem0.extract",
  "mem0.facts.list",
  "mem0.retrieve",
  "memory.add",
  "memory.delete",
  "memory.fence",
  "memory.mine",
  "memory.multiTierQuery",
  "memory.quality",
  "memory.search",
  "memory.update",
  "memory.verify",
  "memory.webHistoryAdd",
  "memory.webHistorySearch",
  "mode.set",
  "model.size.classify",
  "models.checkForUpdates",
  "models.recommended",
  "node.error",
  "node.register",
  "node.result",
  "notifications.configure",
  "offload.cancel",
  "offload.providers",
  "offload.run",
  "paused.transition",
  "persistence.nextStrategy",
  "ping",
  "plugins.list",
  "policy.eval",
  "precommit",
  "prompts.adaptive",
  "providers.deleteCredential",
  "providers.list",
  "providers.refresh",
  "providers.saveCredential",
  "providers.snapshot",
  "providers.switch",
  "providers.test",
  "pwr.advance",
  "pwr.status",
  "quickAction",
  "recipe.cancel",
  "recipe.list",
  "recipe.run",
  "remote.access.clear",
  "remote.access.configure",
  "remote.access.status",
  "replan.maybe",
  "repo.map",
  "research",
  "research.run",
  "route.classify",
  "sandbox.exec",
  "sandbox.list",
  "sandbox.session.destroy",
  "sandbox.session.exec",
  "sandbox.session.list",
  "schedule.create",
  "schedule.delete",
  "schedule.fire",
  "schedule.list",
  "screen.capture",
  "screen.input",
  "screen.keyboard",
  "screen.stream",
  "security.keyExchange",
  "session.create",
  "session.list",
  "shell.precheck",
  "skill.optimize_description",
  "skill.telemetry_corpus",
  "skill.telemetry_mark_outcome",
  "skill.telemetry_record",
  "skills.install",
  "skills.list",
  "skills.search",
  "snippet.delete",
  "snippet.get",
  "snippet.import",
  "snippet.list",
  "snippet.save",
  "snippet.use",
  "sop.cancel",
  "sop.list",
  "sop.run",
  "spec.computeDeltas",
  "spec.divergence",
  "spec.parse",
  "status",
  "task.approve",
  "task.cancel",
  "task.cost.check_cap",
  "task.cost.end",
  "task.cost.get",
  "task.cost.list",
  "task.cost.record",
  "task.cost.set_cap",
  "task.cost.start",
  "task.dispatch",
  "task.reject",
  "teams.board",
  "teams.listTemplates",
  "teams.receive",
  "teams.send",
  "teams.showTemplate",
  "terminal.lastError",
  "train.extract",
  "train.status",
  "triggers.list",
  "verifier.enabled",
  "verifier.history",
  "verifier.lastVerdict",
  "voice.status",
  "wakeup.payload",
  "watch.dispatch",
  "watch.templates",
  "workflow.list",
  "workflow.save",
  "workflow.start",
  "workflow.status",
  "workspace.trust",
  "workspace.trust.list",
  "workspace.untrust",
  "workspaces.list"
] as const;

export type RpcDaemonMethod = (typeof RPC_DAEMON_METHODS)[number];

export const RPC_HKDF_SALT = "wotann-v1" as const;

export const RPC_HKDF_KEY_BYTE_COUNT = 32 as const;

export const RPC_DAEMON_METHOD_SET_HASH = "71bc2276167e87ef233f69f7f22198425d941a2e0b588477445b360d158bb891" as const;

export const RPC_PROTOCOL = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "protocolVersion": 2,
  "wire": {
    "jsonrpc": "2.0"
  },
  "sharedSchemas": {
    "BoundedTextPreview": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "text",
        "truncated",
        "originalLength"
      ],
      "properties": {
        "text": {
          "type": "string",
          "maxLength": 512
        },
        "truncated": {
          "type": "boolean"
        },
        "originalLength": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      }
    },
    "SessionProviderRef": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id"
      ],
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 512
        },
        "model": {
          "type": "string",
          "maxLength": 512
        }
      }
    },
    "SessionApprovalProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "summary",
        "taintLabels",
        "taintSetDigest",
        "reversibilityTier",
        "createdAt"
      ],
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 512
        },
        "summary": {
          "type": "string",
          "maxLength": 512
        },
        "taintLabels": {
          "type": "array",
          "maxItems": 64,
          "items": {
            "type": "string",
            "maxLength": 128
          }
        },
        "taintSetDigest": {
          "type": "string",
          "maxLength": 512
        },
        "reversibilityTier": {
          "type": "string",
          "enum": [
            "reversible",
            "conditionally-reversible",
            "irreversible"
          ]
        },
        "createdAt": {
          "type": "string",
          "maxLength": 512
        }
      }
    },
    "SessionVerificationProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "status",
        "summary",
        "verifier",
        "updatedAt"
      ],
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 512
        },
        "status": {
          "type": "string",
          "enum": [
            "pending",
            "passed",
            "failed"
          ]
        },
        "summary": {
          "type": "string",
          "maxLength": 512
        },
        "verifier": {
          "type": "string",
          "maxLength": 512
        },
        "updatedAt": {
          "type": "string",
          "maxLength": 512
        }
      }
    },
    "SessionProgressProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "completedSteps",
        "totalSteps",
        "status"
      ],
      "properties": {
        "completedSteps": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "totalSteps": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "status": {
          "type": "string",
          "maxLength": 512
        }
      }
    },
    "SessionCostProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "currency",
        "amount"
      ],
      "properties": {
        "currency": {
          "type": "string",
          "maxLength": 512
        },
        "amount": {
          "type": "number",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      }
    },
    "SessionSurfacePresence": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "surface",
        "status",
        "updatedAt"
      ],
      "properties": {
        "surface": {
          "type": "string",
          "maxLength": 512
        },
        "status": {
          "type": "string",
          "maxLength": 512
        },
        "updatedAt": {
          "type": "string",
          "maxLength": 512
        }
      }
    },
    "CompanionEventProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "sequence",
        "type",
        "timestamp",
        "summary"
      ],
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 512
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "type": {
          "type": "string",
          "maxLength": 512
        },
        "timestamp": {
          "type": "string",
          "maxLength": 512
        },
        "summary": {
          "type": "string",
          "maxLength": 512
        },
        "diffPreview": {
          "$ref": "#/components/schemas/BoundedTextPreview"
        },
        "terminalPreview": {
          "$ref": "#/components/schemas/BoundedTextPreview"
        }
      }
    },
    "CompanionSessionProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schemaVersion",
        "id",
        "revision",
        "displayCwd",
        "provider",
        "recentEvents",
        "pendingApprovals",
        "verifications",
        "progress",
        "cost",
        "surfacePresence",
        "updatedAt"
      ],
      "properties": {
        "schemaVersion": {
          "const": 1
        },
        "id": {
          "type": "string",
          "maxLength": 512
        },
        "revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "displayCwd": {
          "type": "string",
          "maxLength": 1024
        },
        "provider": {
          "$ref": "#/components/schemas/SessionProviderRef"
        },
        "recentEvents": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/components/schemas/CompanionEventProjection"
          }
        },
        "pendingApprovals": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/components/schemas/SessionApprovalProjection"
          }
        },
        "verifications": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/components/schemas/SessionVerificationProjection"
          }
        },
        "progress": {
          "$ref": "#/components/schemas/SessionProgressProjection"
        },
        "cost": {
          "$ref": "#/components/schemas/SessionCostProjection"
        },
        "surfacePresence": {
          "type": "array",
          "maxItems": 32,
          "items": {
            "$ref": "#/components/schemas/SessionSurfacePresence"
          }
        },
        "updatedAt": {
          "type": "string",
          "maxLength": 512
        }
      }
    },
    "RelayEnvelope": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "protocolVersion",
        "channelId",
        "direction",
        "sequence",
        "keyEpoch",
        "ciphertext"
      ],
      "properties": {
        "protocolVersion": {
          "const": 1
        },
        "channelId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "direction": {
          "type": "string",
          "enum": [
            "desktop-to-companion",
            "companion-to-desktop"
          ]
        },
        "sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "keyEpoch": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "ciphertext": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1398102,
          "pattern": "^[A-Za-z0-9_-]+$"
        }
      }
    }
  },
  "transports": {
    "companionWebSocket": {
      "bootstrapExemptMethods": [
        "pair",
        "pair.offer",
        "pair.local",
        "security.keyExchange",
        "ping"
      ],
      "methods": {
        "auth.rotate": {
          "authRequired": true,
          "params": {
            "required": [
              "authToken"
            ]
          },
          "result": {
            "required": [
              "success"
            ],
            "optional": [
              "authToken",
              "expiresAt",
              "rotationDueAt",
              "error"
            ]
          }
        },
        "pair.local": {
          "params": {
            "required": [
              "requestId",
              "pin",
              "nonce",
              "deviceName",
              "deviceId"
            ]
          },
          "result": {
            "required": [
              "success"
            ],
            "optional": [
              "sessionId",
              "authToken",
              "authTokenExpiresAt",
              "authTokenRotationDueAt",
              "protocolVersion",
              "handlerSetHash",
              "error"
            ]
          }
        },
        "security.keyExchange": {
          "params": {
            "required": [
              "publicKey"
            ],
            "optional": [
              "deviceId",
              "sessionId"
            ]
          },
          "result": {
            "required": [
              "success"
            ],
            "optional": [
              "publicKey",
              "serverPublicKey",
              "sessionId",
              "keyFingerprint",
              "algorithm",
              "error"
            ]
          }
        },
        "auth.handshake": {
          "authRequired": true,
          "params": {
            "required": []
          },
          "result": {
            "required": [
              "token",
              "protocolVersion",
              "handlerSetHash"
            ],
            "optional": [
              "expiresAt"
            ]
          },
          "notes": "Deliberately not bootstrap-exempt. SB-5: token minting stays behind an authenticated, already-paired session."
        }
      },
      "events": [
        "stream.text",
        "stream.thinking",
        "stream.tool_use",
        "stream.done",
        "stream.error"
      ]
    }
  },
  "crypto": {
    "ecdh": {
      "curve": "P-256",
      "hkdf": {
        "hash": "SHA-256",
        "salt": "wotann-v1",
        "info": "wotann-pair-v2\\0<nonce>",
        "keyByteCount": 32
      }
    }
  }
} as const;

function makeRpcObjectSchema(
  label: string,
  required: readonly string[],
  optional: readonly string[],
): z.ZodType<Readonly<Record<string, unknown>>> {
  const allowed = new Set([...required, ...optional]);
  return z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    for (const field of required) {
      if (!(field in value)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${label}: missing required field "${field}"`,
        });
      }
    }
    for (const field of Object.keys(value)) {
      if (!allowed.has(field)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${label}: unknown field "${field}"`,
        });
      }
    }
  });
}

export const RPC_COMPANION_METHOD_SCHEMAS = {
  "auth.handshake": {
    params: makeRpcObjectSchema("\"auth.handshake\" params", [], []),
    result: makeRpcObjectSchema("\"auth.handshake\" result", ["token", "protocolVersion", "handlerSetHash"], ["expiresAt"]),
  },
  "auth.rotate": {
    params: makeRpcObjectSchema("\"auth.rotate\" params", ["authToken"], []),
    result: makeRpcObjectSchema("\"auth.rotate\" result", ["success"], ["authToken", "expiresAt", "rotationDueAt", "error"]),
  },
  "pair.local": {
    params: makeRpcObjectSchema("\"pair.local\" params", ["requestId", "pin", "nonce", "deviceName", "deviceId"], []),
    result: makeRpcObjectSchema("\"pair.local\" result", ["success"], ["sessionId", "authToken", "authTokenExpiresAt", "authTokenRotationDueAt", "protocolVersion", "handlerSetHash", "error"]),
  },
  "security.keyExchange": {
    params: makeRpcObjectSchema("\"security.keyExchange\" params", ["publicKey"], ["deviceId", "sessionId"]),
    result: makeRpcObjectSchema("\"security.keyExchange\" result", ["success"], ["publicKey", "serverPublicKey", "sessionId", "keyFingerprint", "algorithm", "error"]),
  }
} as const;

const RPC_DAEMON_PARAMS_SCHEMA: z.ZodType<Readonly<Record<string, unknown>>> = z.record(
  z.string(),
  z.unknown(),
);

const RPC_DAEMON_EMPTY_PARAMS_SCHEMA = z.object({}).strict();

const RPC_DAEMON_VOLUME_MOUNT_SCHEMA = z
  .object({
    hostPath: z.string().min(1),
    containerPath: z.string().min(1),
    readOnly: z.boolean(),
  })
  .strict();

const RPC_DAEMON_IMAGE_SCHEMA = z.union([
  z.string().min(1),
  z.object({ base64: z.string().min(1) }).passthrough(),
  z.object({ data: z.string().min(1) }).passthrough(),
]);

const RPC_DAEMON_ATTACHMENT_SCHEMA = z
  .object({
    type: z.string().optional(),
    data: z.string().optional(),
  })
  .passthrough();

const RPC_DAEMON_METHOD_SCHEMAS = {
  "chat.send": z
    .object({
      content: z.string().optional(),
      prompt: z.string().optional(),
      message: z.string().optional(),
      conversationId: z.string().optional(),
      sessionId: z.string().optional(),
      model: z.string().optional(),
      provider: z.string().optional(),
      stream: z.boolean().optional(),
      image: z.string().optional(),
      images: z.array(RPC_DAEMON_IMAGE_SCHEMA).optional(),
      attachments: z.array(RPC_DAEMON_ATTACHMENT_SCHEMA).optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      const hasText = [value.content, value.prompt, value.message].some(
        (item) => typeof item === "string" && item.length > 0,
      );
      const hasMedia =
        (typeof value.image === "string" && value.image.length > 0) ||
        ((value.images?.length ?? 0) > 0) ||
        ((value.attachments?.length ?? 0) > 0);
      if (!hasText && !hasMedia) {
        ctx.addIssue({
          code: "custom",
          path: ["content"],
          message: "chat.send params: content, prompt, message, or media is required",
        });
      }
    }),
  "sandbox.exec": z
    .object({
      command: z.string().min(1),
      backend: z.string().optional(),
      workingDir: z.string().optional(),
      timeoutMs: z.number().positive().optional(),
    })
    .strict(),
  "sandbox.list": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "sandbox.session.exec": z
    .object({
      sessionId: z.string().min(1),
      command: z.string().min(1),
      image: z.string().optional(),
      memoryMb: z.number().positive().optional(),
      cpuLimit: z.number().positive().optional(),
      timeoutMs: z.number().positive().optional(),
      networkPolicy: z.enum(["none", "restricted", "full"]).optional(),
      volumes: z.array(RPC_DAEMON_VOLUME_MOUNT_SCHEMA).optional(),
    })
    .strict(),
  "sandbox.session.list": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "sandbox.session.destroy": z.object({ sessionId: z.string().min(1) }).strict(),
  "providers.list": z.object({ force: z.boolean().optional() }).strict(),
  "providers.snapshot": z.object({ force: z.boolean().optional() }).strict(),
  "providers.saveCredential": z
    .object({
      providerId: z.string().min(1),
      method: z.string().min(1),
      token: z.string().min(1),
      expiresAt: z.number().finite().optional(),
      label: z.string().optional(),
    })
    .strict(),
  "providers.deleteCredential": z.object({ providerId: z.string().min(1) }).strict(),
  "providers.test": z.object({ providerId: z.string().min(1) }).strict(),
  "providers.refresh": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "providers.switch": z
    .object({
      provider: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
    })
    .strict(),
  "config.get": z.object({ key: z.string().optional() }).strict(),
  "config.set": z.object({ key: z.string().min(1), value: z.unknown() }).strict(),
  "config.sync": z
    .object({
      config: z.record(z.string(), z.unknown()).optional(),
      direction: z.enum(["pull", "push"]).optional(),
    })
    .strict(),
  "memory.search": z.object({ query: z.string() }).strict(),
  "memory.verify": z.object({ entryId: z.string().min(1) }).strict(),
  "memory.fence": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "memory.quality": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "memory.mine": z.object({ text: z.string().min(1) }).strict(),
  "memory.add": z
    .object({
      id: z.string().optional(),
      key: z.string().min(1),
      value: z.string().min(1),
      layer: z.string().optional(),
      blockType: z.string().optional(),
      verified: z.boolean().optional(),
      confidence: z.number().min(0).max(1).optional(),
      tags: z.array(z.string()).optional(),
      sessionId: z.string().optional(),
    })
    .strict(),
  "memory.update": z
    .object({
      id: z.string().min(1),
      key: z.string().optional(),
      value: z.string().optional(),
      verified: z.boolean().optional(),
      confidence: z.number().min(0).max(1).optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (
        value.key === undefined &&
        value.value === undefined &&
        value.verified === undefined &&
        value.confidence === undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message: "memory.update params: at least one update field is required",
        });
      }
    }),
  "memory.delete": z.object({ id: z.string().min(1) }).strict(),
} satisfies Partial<Record<RpcDaemonMethod, z.ZodType<Readonly<Record<string, unknown>>>>>;

export function isRpcCompanionBootstrapExemptMethod(
  method: string,
): method is RpcCompanionBootstrapExemptMethod {
  return (RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS as readonly string[]).includes(method);
}

export function isRpcCompanionMethod(method: string): method is RpcCompanionMethod {
  return (RPC_COMPANION_METHODS as readonly string[]).includes(method);
}

export function isRpcDaemonMethod(method: string): method is RpcDaemonMethod {
  return (RPC_DAEMON_METHODS as readonly string[]).includes(method);
}

export function validateRpcCompanionParams(
  method: RpcCompanionMethod,
  params: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return RPC_COMPANION_METHOD_SCHEMAS[method].params.parse(params);
}

export function validateRpcCompanionResult(
  method: RpcCompanionMethod,
  result: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return RPC_COMPANION_METHOD_SCHEMAS[method].result.parse(result);
}

export function validateRpcDaemonParams(
  method: RpcDaemonMethod,
  params: unknown,
): Readonly<Record<string, unknown>> {
  const schema =
    (RPC_DAEMON_METHOD_SCHEMAS as Partial<
      Record<RpcDaemonMethod, z.ZodType<Readonly<Record<string, unknown>>>>
    >)[method] ?? RPC_DAEMON_PARAMS_SCHEMA;
  return schema.parse(params);
}
